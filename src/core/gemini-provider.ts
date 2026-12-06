import {
  API_CONFIG,
  AUDIO_TOKENS_PER_SECOND,
  estimateCostUsd,
  normalizeSourceLang,
  normalizeTargetLang,
  SOURCE_LANG_CONFIG,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import type {SourceLang, TargetLang} from '../shared/types';

export interface TranslateAudioRequest {
  audioBase64: string;
  mimeType: 'audio/wav';
  audioDurationSec: number;
  sourceLang: SourceLang;
  targetLang: TargetLang;
  contextPrompt?: string;
  signal?: AbortSignal;
}

export interface TokenUsage {
  promptTokens: number;
  candidatesTokens: number;
  audioInputTokens: number;
  textInputTokens: number;
  estimatedCostUsd: number;
}

export interface TranslationResult {
  isSpeech: boolean;
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
  usage: TokenUsage;
  latencyMs: number;
}

export interface ModelInfo {
  id: string;
  displayName: string;
  description?: string;
}

export interface TranslatorProvider {
  translateAudio(request: TranslateAudioRequest): Promise<TranslationResult>;
  listModels?(signal?: AbortSignal): Promise<ModelInfo[]>;
  testConnection?(signal?: AbortSignal): Promise<{ok: boolean; error?: string}>;
}

export type ProviderErrorCode =
  | 'AUTH_ERROR'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'BAD_REQUEST'
  | 'PARSE_ERROR';

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly status?: number,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface GeminiProviderConfig {
  apiKey: string;
  modelId: string;
  timeoutMs?: number;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

interface GeminiPromptTokenDetail {
  modality?: string;
  tokenCount?: number;
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  promptTokensDetails?: GeminiPromptTokenDetail[];
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{text?: string}>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: GeminiUsageMetadata;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

interface GeminiListModelsResponse {
  models?: Array<{
    name?: string;
    displayName?: string;
    description?: string;
    supportedGenerationMethods?: string[];
  }>;
}

function buildSystemInstruction(
  rawSourceLang: SourceLang,
  rawTargetLang: TargetLang,
): string {
  const sourceLang = normalizeSourceLang(rawSourceLang);
  const targetName =
    TARGET_LANG_CONFIG[normalizeTargetLang(rawTargetLang)].name;
  if (sourceLang === 'auto') {
    return [
      'You are a real-time subtitle translator for online videos.',
      `Automatically detect the spoken language in the audio, transcribe it accurately in its original language, and translate it into natural, idiomatic ${targetName}.`,
      'Rules:',
      '1. Use the provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous sentences.',
      '2. If the audio contains only background music, silence, sound effects, or unintelligible noise with no human speech, return is_speech: false and empty strings.',
      `3. If the spoken audio is already in ${targetName}, transcribe it cleanly into both source_text and translated_text.`,
      '4. Set detected_lang to the short ISO 639-1 code of the detected spoken language (e.g., "ja", "ko", "es", "fr", "de", "en"), or "" when is_speech is false.',
      '5. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes).',
    ].join('\n');
  }

  const sourceName = SOURCE_LANG_CONFIG[sourceLang].name;
  return [
    `You are a real-time subtitle translator for ${sourceName} online videos.`,
    `Transcribe the spoken ${sourceName} audio accurately and translate it into natural, idiomatic ${targetName}.`,
    'Rules:',
    '1. Use the provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous sentences.',
    `2. If the audio contains only background music, silence, sound effects, or unintelligible noise with no spoken ${sourceName}, return is_speech: false and empty strings.`,
    '3. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes).',
  ].join('\n');
}

function buildUserPrompt(
  rawSourceLang: SourceLang,
  rawTargetLang: TargetLang,
  contextPrompt?: string,
): string {
  const sourceLang = normalizeSourceLang(rawSourceLang);
  const targetName =
    TARGET_LANG_CONFIG[normalizeTargetLang(rawTargetLang)].name;
  const instruction =
    sourceLang === 'auto'
      ? `Now detect the spoken language, transcribe it, and translate the attached audio clip into ${targetName}:`
      : `Now transcribe and translate the attached ${SOURCE_LANG_CONFIG[sourceLang].name} audio clip into ${targetName}:`;
  if (contextPrompt && contextPrompt.trim().length > 0) {
    return `${contextPrompt.trim()}\n\n${instruction}`;
  }
  return instruction;
}

function extractUsage(
  usageMetadata: GeminiUsageMetadata | undefined,
  audioDurationSec: number,
): TokenUsage {
  const fallbackAudioTokens = Math.max(
    0,
    Math.round(audioDurationSec * AUDIO_TOKENS_PER_SECOND),
  );

  if (!usageMetadata || typeof usageMetadata.promptTokenCount !== 'number') {
    const estimatedCostUsd = estimateCostUsd({
      audioInputTokens: fallbackAudioTokens,
      textInputTokens: 0,
      candidatesTokens: 0,
    });
    return {
      promptTokens: fallbackAudioTokens,
      candidatesTokens: 0,
      audioInputTokens: fallbackAudioTokens,
      textInputTokens: 0,
      estimatedCostUsd,
    };
  }

  const promptTokens = Math.max(0, usageMetadata.promptTokenCount);
  const candidatesTokens = Math.max(0, usageMetadata.candidatesTokenCount ?? 0);

  let audioInputTokens = 0;
  let textInputTokens = 0;

  if (
    Array.isArray(usageMetadata.promptTokensDetails) &&
    usageMetadata.promptTokensDetails.length > 0
  ) {
    for (const detail of usageMetadata.promptTokensDetails) {
      const count = Math.max(0, detail.tokenCount ?? 0);
      if (detail.modality?.toUpperCase() === 'AUDIO') {
        audioInputTokens += count;
      } else {
        textInputTokens += count;
      }
    }
    const detailSum = audioInputTokens + textInputTokens;
    if (detailSum < promptTokens) {
      textInputTokens += promptTokens - detailSum;
    }
  } else {
    audioInputTokens = Math.min(promptTokens, fallbackAudioTokens);
    textInputTokens = Math.max(0, promptTokens - audioInputTokens);
  }

  const estimatedCostUsd = estimateCostUsd({
    audioInputTokens,
    textInputTokens,
    candidatesTokens,
  });

  return {
    promptTokens,
    candidatesTokens,
    audioInputTokens,
    textInputTokens,
    estimatedCostUsd,
  };
}

function normalizeDetectedLang(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || !/^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

function parseStructuredSubtitleJson(rawText: string): {
  isSpeech: boolean;
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
} {
  let cleaned = rawText.trim();
  // Strip accidental markdown fences if returned despite responseMimeType
  if (cleaned.startsWith('```')) {
    cleaned = cleaned
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new ProviderError(
      'PARSE_ERROR',
      'Failed to parse Gemini JSON subtitle response',
      undefined,
      false,
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ProviderError(
      'PARSE_ERROR',
      'Gemini response JSON is not an object',
      undefined,
      false,
    );
  }

  const record = parsed as Record<string, unknown>;
  if (
    typeof record.is_speech !== 'boolean' ||
    typeof record.source_text !== 'string' ||
    typeof record.translated_text !== 'string'
  ) {
    throw new ProviderError(
      'PARSE_ERROR',
      'Gemini response JSON missing required fields (is_speech, source_text, translated_text)',
      undefined,
      false,
    );
  }

  const detectedLang = record.is_speech
    ? normalizeDetectedLang(record.detected_lang)
    : undefined;

  return {
    isSpeech: record.is_speech,
    sourceText: record.source_text.trim(),
    translatedText: record.translated_text.trim(),
    ...(detectedLang ? {detectedLang} : {}),
  };
}

function isApiKeyInvalidBody(bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key')
  );
}

/**
 * Gemini REST API client implementing TranslatorProvider.
 * Uses x-goog-api-key header auth, structured JSON output, and automatic
 * compatibility fallback if a model rejects thinkingConfig.
 */
export class GeminiProvider implements TranslatorProvider {
  private apiKey: string;
  private modelId: string;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly unsupportedThinkingModels = new Set<string>();

  constructor(config: GeminiProviderConfig) {
    this.apiKey = config.apiKey;
    this.modelId = config.modelId;
    this.timeoutMs = config.timeoutMs ?? API_CONFIG.REQUEST_TIMEOUT_MS;
    this.baseUrl = (config.baseUrl ?? API_CONFIG.GEMINI_API_BASE).replace(
      /\/+$/,
      '',
    );
    this.fetchFn = config.fetchFn ?? ((...args) => globalThis.fetch(...args));
  }

  updateConfig(
    config: Partial<Pick<GeminiProviderConfig, 'apiKey' | 'modelId'>>,
  ): void {
    if (typeof config.apiKey === 'string') {
      this.apiKey = config.apiKey;
    }
    if (
      typeof config.modelId === 'string' &&
      config.modelId.trim().length > 0
    ) {
      this.modelId = config.modelId.trim();
    }
  }

  isThinkingUnsupported(modelId: string = this.modelId): boolean {
    return this.unsupportedThinkingModels.has(modelId);
  }

  async translateAudio(
    request: TranslateAudioRequest,
  ): Promise<TranslationResult> {
    if (!this.apiKey.trim()) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid API Key or Permission Denied',
        401,
        false,
      );
    }

    const startedAt = Date.now();
    const currentModel = this.modelId;
    const includeThinking = !this.unsupportedThinkingModels.has(currentModel);

    try {
      return await this.executeGenerateContent(
        request,
        currentModel,
        includeThinking,
        startedAt,
      );
    } catch (err) {
      // Automatic one-time fallback if the model rejects thinkingConfig with HTTP 400
      if (
        includeThinking &&
        err instanceof ProviderError &&
        err.code === 'BAD_REQUEST' &&
        err.status === 400
      ) {
        this.unsupportedThinkingModels.add(currentModel);
        return await this.executeGenerateContent(
          request,
          currentModel,
          false,
          startedAt,
        );
      }
      throw err;
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.apiKey.trim()) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid API Key or Permission Denied',
        401,
        false,
      );
    }

    const url = `${this.baseUrl}/models?pageSize=100`;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: {
          'x-goog-api-key': this.apiKey,
        },
      },
      signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response);
    }

    const data = (await response.json()) as GeminiListModelsResponse;
    const models = data.models ?? [];
    return models
      .filter(m => {
        const name = m.name ?? '';
        const methods = m.supportedGenerationMethods ?? [];
        return name.includes('gemini') && methods.includes('generateContent');
      })
      .map(m => {
        const id = (m.name ?? '').replace(/^models\//, '');
        return {
          id,
          displayName: m.displayName || id,
          description: m.description,
        };
      });
  }

  async testConnection(
    signal?: AbortSignal,
  ): Promise<{ok: boolean; error?: string}> {
    if (!this.apiKey.trim()) {
      return {ok: false, error: 'API Key is empty.'};
    }

    const url = `${this.baseUrl}/models/${encodeURIComponent(this.modelId)}`;
    try {
      const response = await this.fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: {
            'x-goog-api-key': this.apiKey,
          },
        },
        signal,
      );

      if (response.ok) {
        return {ok: true};
      }

      const bodyText = await response.text().catch(() => '');
      if (
        response.status === 401 ||
        response.status === 403 ||
        isApiKeyInvalidBody(bodyText)
      ) {
        return {ok: false, error: 'Invalid API Key or Permission Denied.'};
      }
      if (response.status === 404) {
        return {
          ok: false,
          error: `Model "${this.modelId}" not found. Click Refresh Models.`,
        };
      }
      return {ok: false, error: `API returned HTTP ${response.status}.`};
    } catch (err) {
      if (err instanceof ProviderError) {
        return {ok: false, error: err.message};
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Network error.',
      };
    }
  }

  private async executeGenerateContent(
    request: TranslateAudioRequest,
    modelId: string,
    includeThinkingConfig: boolean,
    startedAt: number,
  ): Promise<TranslationResult> {
    const url = `${this.baseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;

    const isAutoDetect = normalizeSourceLang(request.sourceLang) === 'auto';
    const schemaProperties: Record<string, {type: string}> = {
      is_speech: {type: 'BOOLEAN'},
      source_text: {type: 'STRING'},
      translated_text: {type: 'STRING'},
    };
    const schemaRequired = ['is_speech', 'source_text', 'translated_text'];
    if (isAutoDetect) {
      schemaProperties.detected_lang = {type: 'STRING'};
      schemaRequired.push('detected_lang');
    }

    const generationConfig: Record<string, unknown> = {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: schemaProperties,
        required: schemaRequired,
      },
    };

    if (includeThinkingConfig) {
      generationConfig.thinkingConfig = {thinkingBudget: 0};
    }

    const payload = {
      systemInstruction: {
        parts: [
          {
            text: buildSystemInstruction(
              request.sourceLang,
              request.targetLang,
            ),
          },
        ],
      },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: buildUserPrompt(
                request.sourceLang,
                request.targetLang,
                request.contextPrompt,
              ),
            },
            {
              inlineData: {
                mimeType: request.mimeType,
                data: request.audioBase64,
              },
            },
          ],
        },
      ],
      generationConfig,
    };

    const response = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(payload),
      },
      request.signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response);
    }

    let data: GeminiGenerateResponse;
    try {
      data = (await response.json()) as GeminiGenerateResponse;
    } catch {
      throw new ProviderError(
        'PARSE_ERROR',
        'Invalid JSON envelope from Gemini API',
        response.status,
        false,
      );
    }

    const usage = extractUsage(data.usageMetadata, request.audioDurationSec);
    const latencyMs = Math.max(0, Date.now() - startedAt);

    const parts = data.candidates?.[0]?.content?.parts;
    const rawText = parts
      ?.map(p => p.text ?? '')
      .join('')
      .trim();

    if (!rawText) {
      return {
        isSpeech: false,
        sourceText: '',
        translatedText: '',
        usage,
        latencyMs,
      };
    }

    const parsed = parseStructuredSubtitleJson(rawText);
    return {
      ...parsed,
      usage,
      latencyMs,
    };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const onExternalAbort = (): void => {
      controller.abort();
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new ProviderError('TIMEOUT', 'Request aborted', undefined, false);
      }
      externalSignal.addEventListener('abort', onExternalAbort, {once: true});
    }

    try {
      return await this.fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new ProviderError(
          'TIMEOUT',
          `Gemini API request timed out after ${this.timeoutMs}ms`,
          undefined,
          true,
        );
      }
      if (externalSignal?.aborted) {
        throw new ProviderError('TIMEOUT', 'Request aborted', undefined, false);
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ProviderError(
          'TIMEOUT',
          'Gemini API request timed out',
          undefined,
          true,
        );
      }
      throw new ProviderError(
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Network request failed',
        undefined,
        true,
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private async throwHttpError(response: Response): Promise<never> {
    const bodyText = await response.text().catch(() => '');
    const status = response.status;

    if (
      status === 401 ||
      status === 403 ||
      (status === 400 && isApiKeyInvalidBody(bodyText))
    ) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid API Key or Permission Denied',
        status,
        false,
      );
    }

    if (status === 429) {
      throw new ProviderError(
        'RATE_LIMIT',
        'Rate limited by Gemini API',
        status,
        true,
      );
    }

    if (status === 400) {
      throw new ProviderError(
        'BAD_REQUEST',
        `Gemini API bad request (400): ${bodyText.slice(0, 240)}`,
        status,
        false,
      );
    }

    if (status >= 500) {
      throw new ProviderError(
        'NETWORK_ERROR',
        `Gemini API server error (${status})`,
        status,
        true,
      );
    }

    throw new ProviderError(
      'NETWORK_ERROR',
      `Gemini API error (${status}): ${bodyText.slice(0, 240)}`,
      status,
      false,
    );
  }
}
