import {
  API_CONFIG,
  AUDIO_CONFIG,
  normalizeSourceLang,
  normalizeTargetLang,
  SOURCE_LANG_CONFIG,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import {validateEndpointBaseUrl} from '../shared/endpoint-url';
import type {SourceLang, TargetLang} from '../shared/types';
import {
  buildSubtitleSystemInstruction,
  buildSubtitleUserPrompt,
  fetchWithTimeout,
  type ModelInfo,
  normalizeDetectedLang,
  parseStructuredSubtitleJson,
  ProviderError,
  type TokenUsage,
  type TranslateAudioRequest,
  type TranslationResult,
  type TranslatorProvider,
} from './translator-provider';
import {encodeWavBase64} from './wav-encoder';

export type OpenAIAudioEndpointMode = 'chat-completions' | 'whisper-audio';

export interface OpenAICompatibleProviderConfig {
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  translateBaseUrl?: string;
  translateModelId?: string;
  translateApiKey?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

interface OpenAIChatContentPart {
  type?: string;
  text?: string;
}

interface OpenAIChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: {
    audio_tokens?: number;
  };
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | OpenAIChatContentPart[] | null;
    };
  }>;
  usage?: OpenAIChatUsage;
}

interface WhisperAudioSegment {
  text?: string;
  no_speech_prob?: number;
}

interface WhisperAudioResponse {
  text?: string;
  language?: string;
  segments?: WhisperAudioSegment[];
}

interface OpenAIModelsResponse {
  data?: Array<{
    id?: string;
    name?: string;
    owned_by?: string;
  }>;
  models?: Array<{
    id?: string;
    name?: string;
    model?: string;
  }>;
}

const WHISPER_LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  japanese: 'ja',
  korean: 'ko',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  english: 'en',
  chinese: 'zh',
  mandarin: 'zh',
  cantonese: 'yue',
  portuguese: 'pt',
  italian: 'it',
  russian: 'ru',
  arabic: 'ar',
  hindi: 'hi',
};

const WHISPER_NO_SPEECH_THRESHOLD = 0.85;

function extractMessageText(
  content: string | OpenAIChatContentPart[] | null | undefined,
): string {
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function parseTranslatedTextResponse(rawText: string): string {
  let cleaned = stripThinkTags(rawText);
  if (!cleaned) return '';

  if (cleaned.startsWith('```')) {
    cleaned = cleaned
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }

  const extractFromObj = (obj: unknown): string | null => {
    if (!obj || typeof obj !== 'object') return null;
    const rec = obj as Record<string, unknown>;
    if (typeof rec.translated_text === 'string') {
      return rec.translated_text.trim();
    }
    if (typeof rec.translatedText === 'string') {
      return rec.translatedText.trim();
    }
    if (typeof rec.translation === 'string') {
      return rec.translation.trim();
    }
    return null;
  };

  try {
    const parsed = JSON.parse(cleaned);
    const extracted = extractFromObj(parsed);
    if (extracted !== null) return extracted;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        const extracted = extractFromObj(parsed);
        if (extracted !== null) return extracted;
      } catch {
        // Fall through to plain-text fallback
      }
    }
  }

  // If the model returned plain translated text (e.g. without JSON wrapper), use it cleanly
  if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) {
    return cleaned;
  }

  throw new ProviderError(
    'PARSE_ERROR',
    'Failed to parse translation LLM JSON response',
    undefined,
    false,
  );
}

function buildTextTranslationSystemPrompt(
  rawSourceLang: SourceLang,
  rawTargetLang: TargetLang,
  detectedLang?: string,
): string {
  const sourceLang = normalizeSourceLang(rawSourceLang);
  const targetName =
    TARGET_LANG_CONFIG[normalizeTargetLang(rawTargetLang)].name;
  const sourceHint =
    sourceLang !== 'auto'
      ? ` from ${SOURCE_LANG_CONFIG[sourceLang].name}`
      : detectedLang
        ? ` (detected source language: ${detectedLang})`
        : '';

  return [
    'You are a real-time subtitle translator for online videos.',
    `Translate the provided spoken transcript${sourceHint} into natural, idiomatic ${targetName}.`,
    'Rules:',
    '1. Use any provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous lines.',
    `2. If the transcript is already in ${targetName}, return it cleanly with minimal cleanup.`,
    '3. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes).',
    '4. Return ONLY a valid JSON object matching: {"translated_text": string}.',
  ].join('\n');
}

function buildTextTranslationUserPrompt(
  sourceText: string,
  rawTargetLang: TargetLang,
  contextPrompt?: string,
): string {
  const targetName =
    TARGET_LANG_CONFIG[normalizeTargetLang(rawTargetLang)].name;
  const body = `Translate this subtitle line into ${targetName}:\n${sourceText}`;
  if (contextPrompt && contextPrompt.trim().length > 0) {
    return `${contextPrompt.trim()}\n\n${body}`;
  }
  return body;
}

function isSameLanguageAsTarget(
  detectedLang: string | undefined,
  targetLang: TargetLang,
): boolean {
  if (!detectedLang) return false;
  const code = detectedLang.toLowerCase();
  if (targetLang === 'en') {
    return code === 'en' || code.startsWith('en-');
  }
  if (targetLang === 'zh-CN') {
    return code === 'zh' || code === 'zh-cn' || code === 'zh-hans';
  }
  return false;
}

function extractSelfHostedUsage(
  usage: OpenAIChatUsage | undefined,
): TokenUsage {
  const promptTokens = Math.max(0, usage?.prompt_tokens ?? 0);
  const candidatesTokens = Math.max(0, usage?.completion_tokens ?? 0);
  const audioInputTokens = Math.max(
    0,
    usage?.prompt_tokens_details?.audio_tokens ?? 0,
  );
  const textInputTokens = Math.max(0, promptTokens - audioInputTokens);
  return {
    promptTokens,
    candidatesTokens,
    audioInputTokens,
    textInputTokens,
    // Self-hosted local / known-host endpoints incur $0 cloud API cost
    estimatedCostUsd: 0,
  };
}

function isResponseFormatError(message: string): boolean {
  return /\b(response_format|json_object)\b/i.test(message);
}

function isThinkingParamError(message: string): boolean {
  return /\b(think|reasoning_effort|reasoning)\b/i.test(message);
}

function isVerboseJsonError(message: string): boolean {
  return /\b(response_format|verbose_json)\b/i.test(message);
}

function isWhisperModelName(modelId: string): boolean {
  return /whisper/i.test(modelId);
}

function isEndpointMissingError(err: ProviderError): boolean {
  return (
    (err.status === 404 || err.status === 405 || err.status === 501) &&
    !/\bmodel\b/i.test(err.message)
  );
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizeWhisperLanguage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned) return undefined;
  if (
    Object.prototype.hasOwnProperty.call(WHISPER_LANGUAGE_NAME_TO_CODE, cleaned)
  ) {
    return WHISPER_LANGUAGE_NAME_TO_CODE[cleaned];
  }
  return normalizeDetectedLang(cleaned);
}

function isAllSegmentsNoSpeech(
  segments: WhisperAudioSegment[] | undefined,
): boolean {
  if (!Array.isArray(segments) || segments.length === 0) return false;
  return segments.every(
    seg =>
      typeof seg.no_speech_prob === 'number' &&
      seg.no_speech_prob >= WHISPER_NO_SPEECH_THRESHOLD,
  );
}

let cachedSilentProbeWavBase64: string | null = null;

function getSilentProbeWavBase64(): string {
  if (cachedSilentProbeWavBase64 === null) {
    // 100ms of 16kHz mono silence (~3.2 KB WAV) to verify server + model accept audio
    const sampleCount = Math.round(AUDIO_CONFIG.TARGET_SAMPLE_RATE * 0.1);
    cachedSilentProbeWavBase64 = encodeWavBase64(
      new Float32Array(sampleCount),
      AUDIO_CONFIG.TARGET_SAMPLE_RATE,
    );
  }
  return cachedSilentProbeWavBase64;
}

function parseModelsList(data: OpenAIModelsResponse): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = [];

  if (Array.isArray(data.data)) {
    for (const item of data.data) {
      const id = (item.id ?? item.name ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        displayName: item.name?.trim() || id,
        description: item.owned_by ? `Owner: ${item.owned_by}` : undefined,
      });
    }
  }

  if (Array.isArray(data.models)) {
    for (const item of data.models) {
      const id = (item.id ?? item.model ?? item.name ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        displayName: item.name?.trim() || id,
      });
    }
  }

  return out;
}

/**
 * OpenAI-compatible HTTP client implementing TranslatorProvider for locally deployed
 * models (localhost / 127.0.0.1) and known remote hosts (e.g., home Mac mini on LAN/Tailscale).
 *
 * Automatically supports:
 * - Single-stage multimodal Chat Completions (`/chat/completions` with `input_audio`)
 * - Whisper Audio ASR servers (`/audio/transcriptions` and `/audio/translations`)
 * - Two-stage Whisper ASR -> Text Translation LLM (`/audio/transcriptions` + `/chat/completions`
 *   with thinking disabled via `think: false` and `reasoning_effort: "none"`)
 */
export class OpenAICompatibleProvider implements TranslatorProvider {
  private baseUrl: string;
  private modelId: string;
  private apiKey: string;
  private translateBaseUrl: string;
  private translateModelId: string;
  private translateApiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly unsupportedResponseFormatKeys = new Set<string>();
  private readonly unsupportedThinkingDisableKeys = new Set<string>();
  private readonly unsupportedVerboseJsonKeys = new Set<string>();
  private readonly unsupportedTranslationsKeys = new Set<string>();
  private readonly resolvedEndpointModes = new Map<
    string,
    OpenAIAudioEndpointMode
  >();

  constructor(config: OpenAICompatibleProviderConfig) {
    this.baseUrl = config.baseUrl;
    this.modelId = config.modelId.trim();
    this.apiKey = config.apiKey ?? '';
    this.translateBaseUrl = config.translateBaseUrl ?? '';
    this.translateModelId = (config.translateModelId ?? '').trim();
    this.translateApiKey = config.translateApiKey ?? '';
    this.timeoutMs = config.timeoutMs ?? API_CONFIG.REQUEST_TIMEOUT_MS;
    this.fetchFn = config.fetchFn ?? ((...args) => globalThis.fetch(...args));
  }

  updateConfig(
    config: Partial<
      Pick<
        OpenAICompatibleProviderConfig,
        | 'baseUrl'
        | 'modelId'
        | 'apiKey'
        | 'translateBaseUrl'
        | 'translateModelId'
        | 'translateApiKey'
      >
    >,
  ): void {
    if (typeof config.baseUrl === 'string') {
      this.baseUrl = config.baseUrl;
    }
    if (typeof config.modelId === 'string') {
      this.modelId = config.modelId.trim();
    }
    if (typeof config.apiKey === 'string') {
      this.apiKey = config.apiKey;
    }
    if (typeof config.translateBaseUrl === 'string') {
      this.translateBaseUrl = config.translateBaseUrl;
    }
    if (typeof config.translateModelId === 'string') {
      this.translateModelId = config.translateModelId.trim();
    }
    if (typeof config.translateApiKey === 'string') {
      this.translateApiKey = config.translateApiKey;
    }
  }

  private getCacheKey(
    baseUrl: string = this.baseUrl,
    modelId: string = this.modelId,
  ): string {
    const validated = validateEndpointBaseUrl(baseUrl);
    const normalized = validated.ok ? validated.normalizedUrl : baseUrl.trim();
    return `${normalized}::${modelId.trim()}`;
  }

  isResponseFormatUnsupported(
    baseUrl: string = this.baseUrl,
    modelId: string = this.modelId,
  ): boolean {
    return this.unsupportedResponseFormatKeys.has(
      this.getCacheKey(baseUrl, modelId),
    );
  }

  getEndpointMode(
    baseUrl: string = this.baseUrl,
    modelId: string = this.modelId,
  ): OpenAIAudioEndpointMode | undefined {
    return this.resolvedEndpointModes.get(this.getCacheKey(baseUrl, modelId));
  }

  hasTranslateEndpoint(): boolean {
    return (
      this.translateBaseUrl.trim().length > 0 &&
      this.translateModelId.trim().length > 0
    );
  }

  private getValidatedUrl(rawUrl: string): {
    normalizedUrl: string;
    hostLabel: string;
  } {
    const validation = validateEndpointBaseUrl(rawUrl);
    if (!validation.ok) {
      throw new ProviderError(
        'BAD_REQUEST',
        validation.error,
        undefined,
        false,
      );
    }
    return {
      normalizedUrl: validation.normalizedUrl,
      hostLabel: validation.hostLabel,
    };
  }

  private buildHeaders(
    includeJsonContentType: boolean,
    apiKey: string = this.apiKey,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    const token = apiKey.trim();
    if (token.length > 0) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async translateAudio(
    request: TranslateAudioRequest,
  ): Promise<TranslationResult> {
    return await this.translateAudioInternal(request, false);
  }

  private async translateAudioInternal(
    request: TranslateAudioRequest,
    probeOnly: boolean,
  ): Promise<TranslationResult> {
    const {normalizedUrl, hostLabel} = this.getValidatedUrl(this.baseUrl);
    const currentModel = this.modelId.trim();
    if (!currentModel) {
      throw new ProviderError(
        'BAD_REQUEST',
        'Please configure a Model ID for the local / known-host endpoint.',
        undefined,
        false,
      );
    }

    const startedAt = Date.now();
    const cacheKey = `${normalizedUrl}::${currentModel}`;
    const cachedMode = this.resolvedEndpointModes.get(cacheKey);

    if (cachedMode === 'whisper-audio') {
      return await this.executeWhisperAudio(
        request,
        normalizedUrl,
        hostLabel,
        currentModel,
        cacheKey,
        startedAt,
        probeOnly,
      );
    }

    if (cachedMode === 'chat-completions') {
      return await this.executeChatCompletionWithFallback(
        request,
        normalizedUrl,
        hostLabel,
        currentModel,
        cacheKey,
        startedAt,
      );
    }

    // Auto-detect protocol on first call for this (baseUrl, modelId) pair
    if (isWhisperModelName(currentModel)) {
      try {
        const whisperRes = await this.executeWhisperAudio(
          request,
          normalizedUrl,
          hostLabel,
          currentModel,
          cacheKey,
          startedAt,
          probeOnly,
        );
        this.resolvedEndpointModes.set(cacheKey, 'whisper-audio');
        return whisperRes;
      } catch (err) {
        if (err instanceof ProviderError && isEndpointMissingError(err)) {
          const chatRes = await this.executeChatCompletionWithFallback(
            request,
            normalizedUrl,
            hostLabel,
            currentModel,
            cacheKey,
            startedAt,
          );
          this.resolvedEndpointModes.set(cacheKey, 'chat-completions');
          return chatRes;
        }
        throw err;
      }
    }

    try {
      const chatRes = await this.executeChatCompletionWithFallback(
        request,
        normalizedUrl,
        hostLabel,
        currentModel,
        cacheKey,
        startedAt,
      );
      this.resolvedEndpointModes.set(cacheKey, 'chat-completions');
      return chatRes;
    } catch (err) {
      if (err instanceof ProviderError && isEndpointMissingError(err)) {
        const whisperRes = await this.executeWhisperAudio(
          request,
          normalizedUrl,
          hostLabel,
          currentModel,
          cacheKey,
          startedAt,
          probeOnly,
        );
        this.resolvedEndpointModes.set(cacheKey, 'whisper-audio');
        return whisperRes;
      }
      throw err;
    }
  }

  private async executeChatCompletionWithFallback(
    request: TranslateAudioRequest,
    normalizedUrl: string,
    hostLabel: string,
    currentModel: string,
    cacheKey: string,
    startedAt: number,
  ): Promise<TranslationResult> {
    const includeResponseFormat =
      !this.unsupportedResponseFormatKeys.has(cacheKey);

    try {
      return await this.executeChatCompletion(
        request,
        normalizedUrl,
        hostLabel,
        currentModel,
        includeResponseFormat,
        startedAt,
      );
    } catch (err) {
      // Automatic fallback only when the server specifically rejects response_format;
      // cache only after the retry without response_format actually succeeds.
      if (
        includeResponseFormat &&
        err instanceof ProviderError &&
        err.code === 'BAD_REQUEST' &&
        (err.status === 400 || err.status === 422) &&
        isResponseFormatError(err.message)
      ) {
        const retryResult = await this.executeChatCompletion(
          request,
          normalizedUrl,
          hostLabel,
          currentModel,
          false,
          startedAt,
        );
        this.unsupportedResponseFormatKeys.add(cacheKey);
        return retryResult;
      }
      throw err;
    }
  }

  private async executeWhisperAudio(
    request: TranslateAudioRequest,
    normalizedBaseUrl: string,
    hostLabel: string,
    modelId: string,
    cacheKey: string,
    startedAt: number,
    probeOnly: boolean,
  ): Promise<TranslationResult> {
    const sourceLang = normalizeSourceLang(request.sourceLang);
    const targetLang = normalizeTargetLang(request.targetLang);

    const transcription = await this.postWhisperEndpoint(
      `${normalizedBaseUrl}/audio/transcriptions`,
      request,
      hostLabel,
      modelId,
      cacheKey,
      {
        language: sourceLang !== 'auto' ? sourceLang : undefined,
        useVerboseJson: !this.unsupportedVerboseJsonKeys.has(cacheKey),
      },
    );

    const sourceText = transcription.text;
    const detectedLang = transcription.detectedLang;
    let usage = extractSelfHostedUsage(undefined);

    if (!sourceText || transcription.isNoSpeech) {
      return {
        isSpeech: false,
        sourceText: '',
        translatedText: '',
        usage,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    }

    let translatedText = '';
    if (!probeOnly) {
      if (isSameLanguageAsTarget(detectedLang, targetLang)) {
        translatedText = sourceText;
      } else if (this.hasTranslateEndpoint()) {
        try {
          const llmRes = await this.translateTextWithLlm(
            sourceText,
            sourceLang,
            targetLang,
            detectedLang,
            request.contextPrompt,
            request.signal,
          );
          translatedText = llmRes.translatedText;
          usage = llmRes.usage;
        } catch (err) {
          if (err instanceof ProviderError && err.code === 'AUTH_ERROR') {
            throw err;
          }
          // Keep live transcription flowing if Stage-2 translation has a transient hiccup
          console.warn(
            `[Lang Sub] Stage-2 LLM translation fallback on ${this.translateBaseUrl}:`,
            err,
          );
        }
      } else if (
        targetLang === 'en' &&
        !this.unsupportedTranslationsKeys.has(cacheKey)
      ) {
        try {
          const translation = await this.postWhisperEndpoint(
            `${normalizedBaseUrl}/audio/translations`,
            request,
            hostLabel,
            modelId,
            cacheKey,
            {useVerboseJson: false},
          );
          if (translation.text) {
            translatedText = translation.text;
          }
        } catch (err) {
          if (err instanceof ProviderError && isEndpointMissingError(err)) {
            this.unsupportedTranslationsKeys.add(cacheKey);
          } else {
            console.warn(
              `[Lang Sub] Whisper /audio/translations fallback on ${hostLabel}:`,
              err,
            );
          }
        }
      }
    }

    return {
      isSpeech: true,
      sourceText,
      translatedText,
      ...(detectedLang ? {detectedLang} : {}),
      usage,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  private async translateTextWithLlm(
    sourceText: string,
    sourceLang: SourceLang,
    targetLang: TargetLang,
    detectedLang: string | undefined,
    contextPrompt: string | undefined,
    signal?: AbortSignal,
  ): Promise<{translatedText: string; usage: TokenUsage}> {
    const {normalizedUrl, hostLabel} = this.getValidatedUrl(
      this.translateBaseUrl,
    );
    const modelId = this.translateModelId.trim();
    if (!modelId) {
      throw new ProviderError(
        'BAD_REQUEST',
        'Please configure a Translation Model ID.',
        undefined,
        false,
      );
    }

    const cacheKey = `${normalizedUrl}::${modelId}`;
    let includeThinkingDisable =
      !this.unsupportedThinkingDisableKeys.has(cacheKey);
    let includeResponseFormat =
      !this.unsupportedResponseFormatKeys.has(cacheKey);

    const send = async (
      withThinkingDisable: boolean,
      withResponseFormat: boolean,
    ) => {
      const payload: Record<string, unknown> = {
        model: modelId,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: buildTextTranslationSystemPrompt(
              sourceLang,
              targetLang,
              detectedLang,
            ),
          },
          {
            role: 'user',
            content: buildTextTranslationUserPrompt(
              sourceText,
              targetLang,
              contextPrompt,
            ),
          },
        ],
      };

      if (withThinkingDisable) {
        // Send both: Ollama OpenAI-compat honors reasoning_effort: "none",
        // while native Ollama / custom proxies may honor think: false.
        payload.think = false;
        payload.reasoning_effort = 'none';
      }

      if (withResponseFormat) {
        payload.response_format = {type: 'json_object'};
      }

      const response = await fetchWithTimeout(
        this.fetchFn,
        `${normalizedUrl}/chat/completions`,
        {
          method: 'POST',
          headers: this.buildHeaders(true, this.translateApiKey),
          body: JSON.stringify(payload),
        },
        this.timeoutMs,
        `Translation LLM (${hostLabel})`,
        signal,
      );

      if (!response.ok) {
        await this.throwHttpError(response, hostLabel);
      }

      let data: OpenAIChatCompletionResponse;
      try {
        data = (await response.json()) as OpenAIChatCompletionResponse;
      } catch {
        throw new ProviderError(
          'PARSE_ERROR',
          `Invalid JSON envelope from ${hostLabel}`,
          response.status,
          false,
        );
      }

      const rawText = extractMessageText(data.choices?.[0]?.message?.content);
      const translatedText = rawText
        ? parseTranslatedTextResponse(rawText)
        : '';
      return {
        translatedText,
        usage: extractSelfHostedUsage(data.usage),
      };
    };

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await send(includeThinkingDisable, includeResponseFormat);
      } catch (err) {
        if (
          err instanceof ProviderError &&
          err.code === 'BAD_REQUEST' &&
          (err.status === 400 || err.status === 422)
        ) {
          if (includeThinkingDisable && isThinkingParamError(err.message)) {
            includeThinkingDisable = false;
            this.unsupportedThinkingDisableKeys.add(cacheKey);
            continue;
          }
          if (includeResponseFormat && isResponseFormatError(err.message)) {
            includeResponseFormat = false;
            this.unsupportedResponseFormatKeys.add(cacheKey);
            continue;
          }
        }
        throw err;
      }
    }

    return await send(includeThinkingDisable, includeResponseFormat);
  }

  private async postWhisperEndpoint(
    url: string,
    request: TranslateAudioRequest,
    hostLabel: string,
    modelId: string,
    cacheKey: string,
    options: {language?: string; useVerboseJson: boolean},
  ): Promise<{text: string; detectedLang?: string; isNoSpeech: boolean}> {
    const send = async (useVerboseJson: boolean) => {
      const form = new FormData();
      const audioBytes = decodeBase64ToBytes(request.audioBase64);
      form.append(
        'file',
        new Blob([audioBytes.buffer as ArrayBuffer], {type: request.mimeType}),
        'audio.wav',
      );
      form.append('model', modelId);
      form.append('response_format', useVerboseJson ? 'verbose_json' : 'json');
      form.append('temperature', '0');
      if (options.language) {
        form.append('language', options.language);
      }

      const response = await fetchWithTimeout(
        this.fetchFn,
        url,
        {
          method: 'POST',
          headers: this.buildHeaders(false),
          body: form,
        },
        this.timeoutMs,
        `Endpoint (${hostLabel})`,
        request.signal,
      );

      if (!response.ok) {
        await this.throwHttpError(response, hostLabel);
      }

      const rawText = await response.text();
      let data: WhisperAudioResponse;
      try {
        data = JSON.parse(rawText) as WhisperAudioResponse;
      } catch {
        // Some lightweight Whisper servers return plain text directly
        return {
          text: rawText.trim(),
          detectedLang: undefined,
          isNoSpeech: false,
        };
      }

      return {
        text: typeof data.text === 'string' ? data.text.trim() : '',
        detectedLang: normalizeWhisperLanguage(data.language),
        isNoSpeech: isAllSegmentsNoSpeech(data.segments),
      };
    };

    try {
      return await send(options.useVerboseJson);
    } catch (err) {
      if (
        options.useVerboseJson &&
        err instanceof ProviderError &&
        err.code === 'BAD_REQUEST' &&
        (err.status === 400 || err.status === 422) &&
        isVerboseJsonError(err.message)
      ) {
        const retryRes = await send(false);
        this.unsupportedVerboseJsonKeys.add(cacheKey);
        return retryRes;
      }
      throw err;
    }
  }

  private async listModelsFromUrl(
    rawBaseUrl: string,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<ModelInfo[]> {
    const {normalizedUrl, hostLabel} = this.getValidatedUrl(rawBaseUrl);
    const url = `${normalizedUrl}/models`;
    const response = await fetchWithTimeout(
      this.fetchFn,
      url,
      {
        method: 'GET',
        headers: this.buildHeaders(false, apiKey),
      },
      this.timeoutMs,
      `Endpoint (${hostLabel})`,
      signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response, hostLabel);
    }

    let data: OpenAIModelsResponse;
    try {
      data = (await response.json()) as OpenAIModelsResponse;
    } catch {
      throw new ProviderError(
        'PARSE_ERROR',
        `Invalid JSON from ${hostLabel}/models`,
        response.status,
        false,
      );
    }

    return parseModelsList(data);
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return await this.listModelsFromUrl(this.baseUrl, this.apiKey, signal);
  }

  async listTranslateModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return await this.listModelsFromUrl(
      this.translateBaseUrl,
      this.translateApiKey,
      signal,
    );
  }

  async testTranslateConnection(
    signal?: AbortSignal,
  ): Promise<{ok: boolean; error?: string}> {
    const validation = validateEndpointBaseUrl(this.translateBaseUrl);
    if (!validation.ok) {
      return {ok: false, error: validation.error};
    }

    const {normalizedUrl, hostLabel} = validation;
    const url = `${normalizedUrl}/models`;
    try {
      const response = await fetchWithTimeout(
        this.fetchFn,
        url,
        {
          method: 'GET',
          headers: this.buildHeaders(false, this.translateApiKey),
        },
        this.timeoutMs,
        `Translation LLM (${hostLabel})`,
        signal,
      );

      if (response.ok) {
        let models: ModelInfo[] = [];
        try {
          const data = (await response.json()) as OpenAIModelsResponse;
          models = parseModelsList(data);
        } catch {
          models = [];
        }

        const configuredModel = this.translateModelId.trim();
        if (
          configuredModel.length > 0 &&
          models.length > 0 &&
          !models.some(m => m.id === configuredModel)
        ) {
          return {
            ok: false,
            error: `Connected to ${hostLabel}, but translation model "${configuredModel}" was not found. Click Refresh to load available models.`,
          };
        }

        if (configuredModel.length > 0) {
          try {
            const probe = await this.translateTextWithLlm(
              'Hello',
              'auto',
              'zh-CN',
              'en',
              undefined,
              signal,
            );
            if (!probe.translatedText) {
              return {
                ok: false,
                error: `Connected to ${hostLabel}, but "${configuredModel}" returned an empty translation.`,
              };
            }
          } catch (probeErr) {
            return {
              ok: false,
              error:
                probeErr instanceof Error
                  ? probeErr.message
                  : `Translation test failed on ${hostLabel}.`,
            };
          }
        }

        return {ok: true};
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error:
            'Translation LLM authentication failed (HTTP 401/403). Check your API Key / Bearer Token.',
        };
      }
      if (response.status === 404) {
        return {
          ok: false,
          error: `Endpoint /models not found on ${hostLabel} (HTTP 404). Verify the Base URL (e.g., include /v1).`,
        };
      }
      return {
        ok: false,
        error: `Translation host ${hostLabel} returned HTTP ${response.status}.`,
      };
    } catch (err) {
      if (err instanceof ProviderError) {
        if (err.code === 'NETWORK_ERROR') {
          return {
            ok: false,
            error: `Cannot reach translation host ${hostLabel}. Verify the server is running and reachable on your network.`,
          };
        }
        return {ok: false, error: err.message};
      }
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : `Failed to connect to ${hostLabel}.`,
      };
    }
  }

  async testConnection(
    signal?: AbortSignal,
    options?: {probeAudio?: boolean},
  ): Promise<{ok: boolean; error?: string}> {
    const validation = validateEndpointBaseUrl(this.baseUrl);
    if (!validation.ok) {
      return {ok: false, error: validation.error};
    }

    const {normalizedUrl, hostLabel} = validation;
    const url = `${normalizedUrl}/models`;
    try {
      const response = await fetchWithTimeout(
        this.fetchFn,
        url,
        {
          method: 'GET',
          headers: this.buildHeaders(false),
        },
        this.timeoutMs,
        `Endpoint (${hostLabel})`,
        signal,
      );

      if (response.ok) {
        let models: ModelInfo[] = [];
        try {
          const data = (await response.json()) as OpenAIModelsResponse;
          models = parseModelsList(data);
        } catch {
          // Some lightweight servers return 200 OK with non-standard or empty body
          models = [];
        }

        const configuredModel = this.modelId.trim();
        if (
          configuredModel.length > 0 &&
          models.length > 0 &&
          !models.some(m => m.id === configuredModel)
        ) {
          return {
            ok: false,
            error: `Connected to ${hostLabel}, but model "${configuredModel}" was not found. Click Refresh to load available models.`,
          };
        }

        if (configuredModel.length > 0 && options?.probeAudio !== false) {
          try {
            await this.translateAudioInternal(
              {
                audioBase64: getSilentProbeWavBase64(),
                mimeType: 'audio/wav',
                audioDurationSec: 0.1,
                sourceLang: 'auto',
                targetLang: 'en',
                signal,
              },
              true,
            );
          } catch (probeErr) {
            if (probeErr instanceof ProviderError) {
              if (probeErr.code === 'BAD_REQUEST') {
                return {
                  ok: false,
                  error: `Connected to ${hostLabel}, but "${configuredModel}" rejected audio input. Ensure your server supports /chat/completions (input_audio) or Whisper /audio/transcriptions. (${probeErr.message})`,
                };
              }
              if (probeErr.code === 'PARSE_ERROR') {
                return {
                  ok: false,
                  error: `Connected to ${hostLabel}, but "${configuredModel}" did not return valid subtitle JSON.`,
                };
              }
              return {ok: false, error: probeErr.message};
            }
            return {
              ok: false,
              error:
                probeErr instanceof Error
                  ? probeErr.message
                  : `Audio probe failed on ${hostLabel}.`,
            };
          }
        }

        return {ok: true};
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error:
            'Authentication failed (HTTP 401/403). Check your API Key / Bearer Token.',
        };
      }
      if (response.status === 404) {
        return {
          ok: false,
          error: `Endpoint /models not found on ${hostLabel} (HTTP 404). Verify the Base URL (e.g., include /v1).`,
        };
      }
      return {
        ok: false,
        error: `Host ${hostLabel} returned HTTP ${response.status}.`,
      };
    } catch (err) {
      if (err instanceof ProviderError) {
        if (err.code === 'NETWORK_ERROR') {
          return {
            ok: false,
            error: `Cannot reach ${hostLabel}. Verify the server is running, bound to a reachable address, and not blocked by a firewall.`,
          };
        }
        return {ok: false, error: err.message};
      }
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : `Failed to connect to ${hostLabel}.`,
      };
    }
  }

  private async executeChatCompletion(
    request: TranslateAudioRequest,
    normalizedBaseUrl: string,
    hostLabel: string,
    modelId: string,
    includeResponseFormat: boolean,
    startedAt: number,
  ): Promise<TranslationResult> {
    const url = `${normalizedBaseUrl}/chat/completions`;
    const payload: Record<string, unknown> = {
      model: modelId,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: buildSubtitleSystemInstruction(
            request.sourceLang,
            request.targetLang,
            {includeJsonSchemaHint: true},
          ),
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: buildSubtitleUserPrompt(
                request.sourceLang,
                request.targetLang,
                request.contextPrompt,
              ),
            },
            {
              type: 'input_audio',
              input_audio: {
                data: request.audioBase64,
                format: 'wav',
              },
            },
          ],
        },
      ],
    };

    if (includeResponseFormat) {
      payload.response_format = {type: 'json_object'};
    }

    const response = await fetchWithTimeout(
      this.fetchFn,
      url,
      {
        method: 'POST',
        headers: this.buildHeaders(true),
        body: JSON.stringify(payload),
      },
      this.timeoutMs,
      `Endpoint (${hostLabel})`,
      request.signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response, hostLabel);
    }

    let data: OpenAIChatCompletionResponse;
    try {
      data = (await response.json()) as OpenAIChatCompletionResponse;
    } catch {
      throw new ProviderError(
        'PARSE_ERROR',
        `Invalid JSON envelope from ${hostLabel}`,
        response.status,
        false,
      );
    }

    const usage = extractSelfHostedUsage(data.usage);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const rawText = extractMessageText(data.choices?.[0]?.message?.content);

    if (!rawText) {
      return {
        isSpeech: false,
        sourceText: '',
        translatedText: '',
        usage,
        latencyMs,
      };
    }

    const parsed = parseStructuredSubtitleJson(rawText, 'Endpoint');
    return {
      ...parsed,
      usage,
      latencyMs,
    };
  }

  private async throwHttpError(
    response: Response,
    hostLabel: string,
  ): Promise<never> {
    const bodyText = await response.text().catch(() => '');
    const status = response.status;

    if (status === 401 || status === 403) {
      throw new ProviderError(
        'AUTH_ERROR',
        `Authentication failed on ${hostLabel} (HTTP ${status})`,
        status,
        false,
      );
    }

    if (status === 429) {
      throw new ProviderError(
        'RATE_LIMIT',
        `Rate limited by ${hostLabel}`,
        status,
        true,
      );
    }

    if (status === 404 || status === 405 || status === 501) {
      const isModelNotFound = /\bmodel\b/i.test(bodyText);
      const prefix = isModelNotFound
        ? `Model not found on ${hostLabel}`
        : `Endpoint not found on ${hostLabel}`;
      throw new ProviderError(
        'BAD_REQUEST',
        `${prefix} (${status}): ${bodyText.slice(0, 200)}`,
        status,
        false,
      );
    }

    if (status === 400 || status === 422) {
      throw new ProviderError(
        'BAD_REQUEST',
        `Endpoint (${hostLabel}) rejected request (${status}): ${bodyText.slice(0, 240)}`,
        status,
        false,
      );
    }

    if (status >= 500) {
      throw new ProviderError(
        'NETWORK_ERROR',
        `Endpoint (${hostLabel}) server error (${status})`,
        status,
        true,
      );
    }

    throw new ProviderError(
      'NETWORK_ERROR',
      `Endpoint (${hostLabel}) error (${status}): ${bodyText.slice(0, 240)}`,
      status,
      false,
    );
  }
}
