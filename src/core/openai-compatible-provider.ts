import {
  API_CONFIG,
  AUDIO_CONFIG,
  normalizeSourceLang,
  normalizeTargetLang,
} from '../shared/constants';
import {validateEndpointBaseUrl} from '../shared/endpoint-url';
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

function isVerboseJsonError(message: string): boolean {
  return /\b(response_format|verbose_json)\b/i.test(message);
}

/**
 * HTTP 404/405/501 error that records whether the server reported a missing model (from the
 * response body) versus a missing/unimplemented endpoint route.
 */
class NotFoundProviderError extends ProviderError {
  constructor(
    message: string,
    status: number,
    readonly isModelNotFound: boolean,
  ) {
    super('BAD_REQUEST', message, status, false);
    this.name = 'NotFoundProviderError';
  }
}

function isEndpointMissingError(err: unknown): boolean {
  return err instanceof NotFoundProviderError && !err.isModelNotFound;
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
 * Automatically supports both:
 * - Multimodal Chat Completions (`/chat/completions` with `input_audio` WAV payload)
 * - Whisper Audio ASR servers (`/audio/transcriptions` and `/audio/translations` via multipart WAV)
 */
export class OpenAICompatibleProvider implements TranslatorProvider {
  private baseUrl: string;
  private modelId: string;
  private apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly unsupportedResponseFormatKeys = new Set<string>();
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
    this.timeoutMs = config.timeoutMs ?? API_CONFIG.REQUEST_TIMEOUT_MS;
    this.fetchFn = config.fetchFn ?? ((...args) => globalThis.fetch(...args));
  }

  updateConfig(
    config: Partial<
      Pick<OpenAICompatibleProviderConfig, 'baseUrl' | 'modelId' | 'apiKey'>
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

  private getValidatedBaseUrl(): {normalizedUrl: string; hostLabel: string} {
    const validation = validateEndpointBaseUrl(this.baseUrl);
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
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    const token = this.apiKey.trim();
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
    const {normalizedUrl, hostLabel} = this.getValidatedBaseUrl();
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

    // Always prefer /chat/completions (supports full audio-to-subtitle translation into any
    // target language, including unified servers exposing Whisper model names). Fall back to
    // Whisper /audio/transcriptions only when /chat/completions is not implemented (404/405/501).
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
      if (!isEndpointMissingError(err)) {
        throw err;
      }
      const chatStatus = (err as ProviderError).status;
      let whisperRes: TranslationResult;
      try {
        whisperRes = await this.executeWhisperAudio(
          request,
          normalizedUrl,
          hostLabel,
          currentModel,
          cacheKey,
          startedAt,
          probeOnly,
        );
      } catch (whisperErr) {
        if (isEndpointMissingError(whisperErr)) {
          const whisperStatus = (whisperErr as ProviderError).status;
          throw new ProviderError(
            'BAD_REQUEST',
            `Neither /chat/completions (HTTP ${chatStatus}) nor /audio/transcriptions (HTTP ${whisperStatus}) is available on ${hostLabel}. Verify the Base URL (e.g., include /v1).`,
            whisperStatus,
            false,
          );
        }
        throw whisperErr;
      }
      this.resolvedEndpointModes.set(cacheKey, 'whisper-audio');
      return whisperRes;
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
    // Decode the base64 WAV once and reuse the Blob across all Whisper requests for this chunk
    const audioBlob = new Blob(
      [decodeBase64ToBytes(request.audioBase64).buffer as ArrayBuffer],
      {type: request.mimeType},
    );

    const transcription = await this.postWhisperEndpoint(
      `${normalizedBaseUrl}/audio/transcriptions`,
      request,
      audioBlob,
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
    const usage = extractSelfHostedUsage(undefined);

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
    if (!probeOnly && targetLang === 'en') {
      if (detectedLang === 'en') {
        translatedText = sourceText;
      } else if (!this.unsupportedTranslationsKeys.has(cacheKey)) {
        try {
          const translation = await this.postWhisperEndpoint(
            `${normalizedBaseUrl}/audio/translations`,
            request,
            audioBlob,
            hostLabel,
            modelId,
            cacheKey,
            {useVerboseJson: false},
          );
          if (translation.text) {
            translatedText = translation.text;
          }
        } catch (err) {
          if (isEndpointMissingError(err)) {
            this.unsupportedTranslationsKeys.add(cacheKey);
          } else {
            // Fall back to transcription-only if /audio/translations fails transiently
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

  private async postWhisperEndpoint(
    url: string,
    request: TranslateAudioRequest,
    audioBlob: Blob,
    hostLabel: string,
    modelId: string,
    cacheKey: string,
    options: {language?: string; useVerboseJson: boolean},
  ): Promise<{text: string; detectedLang?: string; isNoSpeech: boolean}> {
    const send = async (useVerboseJson: boolean) => {
      const form = new FormData();
      form.append('file', audioBlob, 'audio.wav');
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

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const {normalizedUrl, hostLabel} = this.getValidatedBaseUrl();
    const url = `${normalizedUrl}/models`;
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
      // Classify from the response body only (never the host label, which may contain "model")
      const isModelNotFound = /\bmodel\b/i.test(bodyText);
      const prefix = isModelNotFound
        ? `Model not found on ${hostLabel}`
        : `Endpoint not found on ${hostLabel}`;
      throw new NotFoundProviderError(
        `${prefix} (${status}): ${bodyText.slice(0, 200)}`,
        status,
        isModelNotFound,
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
