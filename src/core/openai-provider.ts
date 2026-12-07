import {
  API_CONFIG,
  estimateOpenAICostUsd,
  OPENAI_AUDIO_TOKENS_PER_SECOND,
} from '../shared/constants';
import {
  buildSubtitleSystemInstruction,
  buildSubtitleUserPrompt,
  type ChatMessageContentPart,
  extractChatMessageText,
  fetchWithTimeout,
  isResponseFormatError,
  type ModelInfo,
  parseStructuredSubtitleJson,
  ProviderError,
  type TokenUsage,
  type TranslateAudioRequest,
  type TranslationResult,
  type TranslatorProvider,
} from './translator-provider';

export interface OpenAIProviderConfig {
  apiKey: string;
  modelId: string;
  timeoutMs?: number;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  unsupportedResponseFormatModels?: Iterable<string>;
  onResponseFormatUnsupported?: (modelId: string) => void;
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
      content?: string | ChatMessageContentPart[] | null;
    };
  }>;
  usage?: OpenAIChatUsage;
}

interface OpenAIModelsListResponse {
  data?: Array<{
    id?: string;
    owned_by?: string;
  }>;
}

/**
 * Returns whether an OpenAI model ID looks like an audio-capable Chat Completions model
 * (excluding Realtime, Whisper/Transcribe, and TTS-only models).
 */
export function isAudioChatModelId(id: string): boolean {
  const lower = id.toLowerCase();
  if (!lower.includes('audio')) return false;
  if (
    lower.includes('realtime') ||
    lower.includes('transcribe') ||
    lower.includes('tts') ||
    lower.includes('whisper')
  ) {
    return false;
  }
  return true;
}

function extractUsage(
  usage: OpenAIChatUsage | undefined,
  audioDurationSec: number,
  modelId: string,
): TokenUsage {
  const fallbackAudioTokens = Math.max(
    0,
    Math.round(audioDurationSec * OPENAI_AUDIO_TOKENS_PER_SECOND),
  );

  if (!usage || typeof usage.prompt_tokens !== 'number') {
    const estimatedCostUsd = estimateOpenAICostUsd(modelId, {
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

  const promptTokens = Math.max(0, usage.prompt_tokens);
  const candidatesTokens = Math.max(0, usage.completion_tokens ?? 0);

  let audioInputTokens: number;
  if (typeof usage.prompt_tokens_details?.audio_tokens === 'number') {
    audioInputTokens = Math.min(
      promptTokens,
      Math.max(0, usage.prompt_tokens_details.audio_tokens),
    );
  } else {
    audioInputTokens = Math.min(promptTokens, fallbackAudioTokens);
  }
  const textInputTokens = Math.max(0, promptTokens - audioInputTokens);

  const estimatedCostUsd = estimateOpenAICostUsd(modelId, {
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

/**
 * OpenAI (ChatGPT API) client implementing TranslatorProvider.
 * Uses Chat Completions with `input_audio` (WAV), Bearer header auth,
 * structured JSON output with automatic fallback, and model-aware cost tracking.
 */
export class OpenAIProvider implements TranslatorProvider {
  private apiKey: string;
  private modelId: string;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly unsupportedResponseFormatModels = new Set<string>();
  private readonly onResponseFormatUnsupported?: (modelId: string) => void;

  constructor(config: OpenAIProviderConfig) {
    this.apiKey = config.apiKey;
    this.modelId = config.modelId.trim();
    this.timeoutMs = config.timeoutMs ?? API_CONFIG.REQUEST_TIMEOUT_MS;
    this.baseUrl = (config.baseUrl ?? API_CONFIG.OPENAI_API_BASE).replace(
      /\/+$/,
      '',
    );
    this.fetchFn = config.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.onResponseFormatUnsupported = config.onResponseFormatUnsupported;
    for (const model of config.unsupportedResponseFormatModels ?? []) {
      const trimmed = model.trim();
      if (trimmed) {
        this.unsupportedResponseFormatModels.add(trimmed);
      }
    }
  }

  updateConfig(
    config: Partial<Pick<OpenAIProviderConfig, 'apiKey' | 'modelId'>>,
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

  isResponseFormatUnsupported(modelId: string = this.modelId): boolean {
    return this.unsupportedResponseFormatModels.has(modelId.trim());
  }

  private buildHeaders(
    includeJsonContentType: boolean,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey.trim()}`,
    };
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  async translateAudio(
    request: TranslateAudioRequest,
  ): Promise<TranslationResult> {
    if (!this.apiKey.trim()) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid OpenAI API Key or Permission Denied',
        401,
        false,
      );
    }

    const currentModel = this.modelId.trim();
    if (!currentModel) {
      throw new ProviderError(
        'BAD_REQUEST',
        'Please configure an OpenAI Model ID.',
        undefined,
        false,
      );
    }

    const startedAt = Date.now();
    const includeResponseFormat =
      !this.unsupportedResponseFormatModels.has(currentModel);

    try {
      return await this.executeChatCompletion(
        request,
        currentModel,
        includeResponseFormat,
        startedAt,
      );
    } catch (err) {
      if (
        includeResponseFormat &&
        err instanceof ProviderError &&
        err.code === 'BAD_REQUEST' &&
        (err.status === 400 || err.status === 422) &&
        isResponseFormatError(err.message)
      ) {
        const retryResult = await this.executeChatCompletion(
          request,
          currentModel,
          false,
          startedAt,
        );
        if (!this.unsupportedResponseFormatModels.has(currentModel)) {
          this.unsupportedResponseFormatModels.add(currentModel);
          this.onResponseFormatUnsupported?.(currentModel);
        }
        return retryResult;
      }
      throw err;
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.apiKey.trim()) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid OpenAI API Key or Permission Denied',
        401,
        false,
      );
    }

    const url = `${this.baseUrl}/models`;
    const response = await fetchWithTimeout(
      this.fetchFn,
      url,
      {
        method: 'GET',
        headers: this.buildHeaders(false),
      },
      this.timeoutMs,
      'OpenAI API',
      signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response);
    }

    let data: OpenAIModelsListResponse;
    try {
      data = (await response.json()) as OpenAIModelsListResponse;
    } catch {
      throw new ProviderError(
        'PARSE_ERROR',
        'Invalid JSON envelope from OpenAI API /models',
        response.status,
        false,
      );
    }

    const seen = new Set<string>();
    const models: ModelInfo[] = [];
    for (const item of data.data ?? []) {
      const id = (item.id ?? '').trim();
      if (!id || seen.has(id) || !isAudioChatModelId(id)) continue;
      seen.add(id);
      models.push({
        id,
        displayName: id,
        description: item.owned_by ? `Owner: ${item.owned_by}` : undefined,
      });
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }

  async testConnection(
    signal?: AbortSignal,
  ): Promise<{ok: boolean; error?: string; warning?: string}> {
    if (!this.apiKey.trim()) {
      return {ok: false, error: 'OpenAI API Key is empty.'};
    }

    const currentModel = this.modelId.trim();
    if (!currentModel) {
      return {ok: false, error: 'OpenAI Model ID is empty.'};
    }

    const url = `${this.baseUrl}/models/${encodeURIComponent(currentModel)}`;
    try {
      const response = await fetchWithTimeout(
        this.fetchFn,
        url,
        {
          method: 'GET',
          headers: this.buildHeaders(false),
        },
        this.timeoutMs,
        'OpenAI API',
        signal,
      );

      if (response.ok) {
        if (!isAudioChatModelId(currentModel)) {
          return {
            ok: true,
            warning: `Model "${currentModel}" may not support Chat Completions audio input. Select an audio model (e.g. gpt-audio-mini or gpt-audio) or click Refresh.`,
          };
        }
        return {ok: true};
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error: 'Invalid OpenAI API Key or Permission Denied.',
        };
      }
      if (response.status === 404) {
        return {
          ok: false,
          error: `Model "${currentModel}" not found. Click Refresh Models.`,
        };
      }
      return {
        ok: false,
        error: `OpenAI API returned HTTP ${response.status}.`,
      };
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

  private async executeChatCompletion(
    request: TranslateAudioRequest,
    modelId: string,
    includeResponseFormat: boolean,
    startedAt: number,
  ): Promise<TranslationResult> {
    const url = `${this.baseUrl}/chat/completions`;
    const payload: Record<string, unknown> = {
      model: modelId,
      modalities: ['text'],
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
      'OpenAI API',
      request.signal,
    );

    if (!response.ok) {
      await this.throwHttpError(response, modelId);
    }

    let data: OpenAIChatCompletionResponse;
    try {
      data = (await response.json()) as OpenAIChatCompletionResponse;
    } catch {
      throw new ProviderError(
        'PARSE_ERROR',
        'Invalid JSON envelope from OpenAI API',
        response.status,
        false,
      );
    }

    const usage = extractUsage(data.usage, request.audioDurationSec, modelId);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const rawText = extractChatMessageText(data.choices?.[0]?.message?.content);

    if (!rawText) {
      return {
        isSpeech: false,
        sourceText: '',
        translatedText: '',
        usage,
        latencyMs,
      };
    }

    const parsed = parseStructuredSubtitleJson(rawText, 'OpenAI');
    return {
      ...parsed,
      usage,
      latencyMs,
    };
  }

  private async throwHttpError(
    response: Response,
    modelId?: string,
  ): Promise<never> {
    const bodyText = await response.text().catch(() => '');
    const status = response.status;

    if (status === 401 || status === 403) {
      throw new ProviderError(
        'AUTH_ERROR',
        'Invalid OpenAI API Key or Permission Denied',
        status,
        false,
      );
    }

    if (status === 429) {
      const isQuota = /insufficient_quota/i.test(bodyText);
      if (isQuota) {
        throw new ProviderError(
          'QUOTA_EXCEEDED',
          'OpenAI API quota exceeded (429). Check your billing plan.',
          status,
          false,
        );
      }
      throw new ProviderError(
        'RATE_LIMIT',
        'Rate limited by OpenAI API',
        status,
        true,
      );
    }

    if (status === 404) {
      throw new ProviderError(
        'BAD_REQUEST',
        modelId
          ? `OpenAI model "${modelId}" not found (404).`
          : 'OpenAI API endpoint not found (404).',
        status,
        false,
      );
    }

    if (status === 400 || status === 422) {
      throw new ProviderError(
        'BAD_REQUEST',
        `OpenAI API bad request (${status}): ${bodyText.slice(0, 240)}`,
        status,
        false,
      );
    }

    if (status >= 500) {
      throw new ProviderError(
        'NETWORK_ERROR',
        `OpenAI API server error (${status})`,
        status,
        true,
      );
    }

    throw new ProviderError(
      'NETWORK_ERROR',
      `OpenAI API error (${status}): ${bodyText.slice(0, 240)}`,
      status,
      false,
    );
  }
}
