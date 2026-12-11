import {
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
  testConnection?(
    signal?: AbortSignal,
  ): Promise<{ok: boolean; error?: string; warning?: string}>;
}

export interface ChatMessageContentPart {
  type?: string;
  text?: string;
}

/**
 * Extracts and trims plain text from OpenAI-style chat message content (string or content-part array).
 */
export function extractChatMessageText(
  content: string | ChatMessageContentPart[] | null | undefined,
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

/**
 * Detects HTTP 400/422 error messages indicating the server rejected `response_format: json_object`.
 */
export function isResponseFormatError(message: string): boolean {
  return /\b(response_format|json_object)\b/i.test(message);
}

export type ProviderErrorCode =
  | 'AUTH_ERROR'
  | 'QUOTA_EXCEEDED'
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

export type ChunkErrorAction =
  | {type: 'stop'; errorMessage: string}
  | {type: 'backoff'; statusBadge: string}
  | {type: 'skip'; statusBadge?: string; consecutiveBadRequests: number};

/**
 * Maps a ProviderError thrown while translating a chunk to the offscreen loop action.
 */
export function resolveChunkErrorAction(
  err: ProviderError,
  consecutiveBadRequests: number,
  maxConsecutiveBadRequests: number,
): ChunkErrorAction {
  if (err.code === 'AUTH_ERROR') {
    return {
      type: 'stop',
      errorMessage: err.message || 'Invalid API Key or Permission Denied',
    };
  }

  if (err.code === 'QUOTA_EXCEEDED') {
    return {
      type: 'stop',
      errorMessage:
        err.message || 'API quota exceeded. Check your billing plan.',
    };
  }

  if (err.code === 'RATE_LIMIT') {
    return {
      type: 'backoff',
      statusBadge: 'Rate limited, retrying...',
    };
  }

  if (err.code === 'BAD_REQUEST') {
    const nextBadRequests = consecutiveBadRequests + 1;
    if (nextBadRequests >= maxConsecutiveBadRequests) {
      return {
        type: 'stop',
        errorMessage:
          err.message ||
          'Provider repeatedly rejected audio requests. Check your model and endpoint settings.',
      };
    }
    return {
      type: 'skip',
      statusBadge: err.message.slice(0, 96),
      consecutiveBadRequests: nextBadRequests,
    };
  }

  return {
    type: 'skip',
    consecutiveBadRequests,
  };
}

export function buildSubtitleSystemInstruction(
  rawSourceLang: SourceLang,
  rawTargetLang: TargetLang,
  options?: {includeJsonSchemaHint?: boolean},
): string {
  const sourceLang = normalizeSourceLang(rawSourceLang);
  const targetName =
    TARGET_LANG_CONFIG[normalizeTargetLang(rawTargetLang)].name;
  const includeJsonHint = options?.includeJsonSchemaHint === true;

  if (sourceLang === 'auto') {
    const lines = [
      'You are a real-time subtitle translator for online videos.',
      `Automatically detect the spoken language in the audio, transcribe it accurately in its original language, and translate it into natural, idiomatic ${targetName}.`,
      'Rules:',
      '1. Use the provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous sentences.',
      '2. If the audio contains only background music, silence, sound effects, or unintelligible noise with no human speech, return is_speech: false and empty strings.',
      `3. If the spoken audio is already in ${targetName}, transcribe it cleanly into both source_text and translated_text.`,
      '4. Set detected_lang to the short ISO 639-1 code of the detected spoken language (e.g., "ja", "ko", "es", "fr", "de", "en"), or "" when is_speech is false.',
      '5. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes).',
    ];
    if (includeJsonHint) {
      lines.push(
        '6. Return ONLY a valid JSON object matching: {"is_speech": boolean, "source_text": string, "translated_text": string, "detected_lang": string}.',
      );
    }
    return lines.join('\n');
  }

  const sourceName = SOURCE_LANG_CONFIG[sourceLang].name;
  const lines = [
    `You are a real-time subtitle translator for ${sourceName} online videos.`,
    `Transcribe the spoken ${sourceName} audio accurately and translate it into natural, idiomatic ${targetName}.`,
    'Rules:',
    '1. Use the provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous sentences.',
    `2. If the audio contains only background music, silence, sound effects, or unintelligible noise with no spoken ${sourceName}, return is_speech: false and empty strings.`,
    '3. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes).',
  ];
  if (includeJsonHint) {
    lines.push(
      '4. Return ONLY a valid JSON object matching: {"is_speech": boolean, "source_text": string, "translated_text": string}.',
    );
  }
  return lines.join('\n');
}

export function buildSubtitleUserPrompt(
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

export function normalizeDetectedLang(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || !/^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function parseStructuredSubtitleJson(
  rawText: string,
  providerLabel = 'Provider',
): {
  isSpeech: boolean;
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
} {
  let cleaned = rawText.trim();
  // Strip accidental markdown fences if returned despite JSON formatting instructions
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
    // Fallback for local models that wrap JSON in short leading/trailing prose
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        throw new ProviderError(
          'PARSE_ERROR',
          `Failed to parse ${providerLabel} JSON subtitle response`,
          undefined,
          false,
        );
      }
    } else {
      throw new ProviderError(
        'PARSE_ERROR',
        `Failed to parse ${providerLabel} JSON subtitle response`,
        undefined,
        false,
      );
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ProviderError(
      'PARSE_ERROR',
      `${providerLabel} response JSON is not an object`,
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
      `${providerLabel} response JSON missing required fields (is_speech, source_text, translated_text)`,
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

export async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  providerLabel: string,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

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
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new ProviderError(
        'TIMEOUT',
        `${providerLabel} request timed out after ${timeoutMs}ms`,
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
        `${providerLabel} request timed out`,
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
