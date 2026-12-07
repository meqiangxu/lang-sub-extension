import {API_CONFIG, AUDIO_CONFIG} from '../shared/constants';
import {validateEndpointBaseUrl} from '../shared/endpoint-url';
import {
  buildSubtitleSystemInstruction,
  buildSubtitleUserPrompt,
  fetchWithTimeout,
  type ModelInfo,
  parseStructuredSubtitleJson,
  ProviderError,
  type TokenUsage,
  type TranslateAudioRequest,
  type TranslationResult,
  type TranslatorProvider,
} from './translator-provider';
import {encodeWavBase64} from './wav-encoder';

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

let cachedSilentProbeWavBase64: string | null = null;

function getSilentProbeWavBase64(): string {
  if (cachedSilentProbeWavBase64 === null) {
    // 100ms of 16kHz mono silence (~3.2 KB WAV) to verify server + model accept input_audio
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
 * Uses `/chat/completions` with `input_audio` WAV payload, optional Bearer auth,
 * `/models` discovery, and automatic fallback if a server rejects `response_format`.
 */
export class OpenAICompatibleProvider implements TranslatorProvider {
  private baseUrl: string;
  private modelId: string;
  private apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly unsupportedResponseFormatKeys = new Set<string>();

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

  isResponseFormatUnsupported(
    baseUrl: string = this.baseUrl,
    modelId: string = this.modelId,
  ): boolean {
    const validated = validateEndpointBaseUrl(baseUrl);
    const normalized = validated.ok ? validated.normalizedUrl : baseUrl.trim();
    return this.unsupportedResponseFormatKeys.has(
      `${normalized}::${modelId.trim()}`,
    );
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
            await this.translateAudio({
              audioBase64: getSilentProbeWavBase64(),
              mimeType: 'audio/wav',
              audioDurationSec: 0.1,
              sourceLang: 'auto',
              targetLang: 'en',
              signal,
            });
          } catch (probeErr) {
            if (probeErr instanceof ProviderError) {
              if (probeErr.code === 'BAD_REQUEST') {
                return {
                  ok: false,
                  error: `Connected to ${hostLabel}, but "${configuredModel}" rejected audio input (input_audio). Ensure your server and model support multimodal audio input. (${probeErr.message})`,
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

    if (status === 404) {
      throw new ProviderError(
        'BAD_REQUEST',
        `Endpoint or model not found on ${hostLabel} (404): ${bodyText.slice(0, 200)}`,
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
