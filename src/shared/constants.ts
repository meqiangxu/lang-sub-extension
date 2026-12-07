import type {
  ExtensionSettings,
  MonthlyUsage,
  ProviderType,
  SessionState,
  SessionUsage,
  SourceLang,
  TargetLang,
} from './types';

export const DEFAULT_PROVIDER_TYPE: ProviderType = 'gemini';
export const DEFAULT_MODEL_ID = 'gemini-3-flash-preview';
export const DEFAULT_OPENAI_MODEL_ID = 'gpt-audio-mini';
export const DEFAULT_CUSTOM_BASE_URL = 'http://localhost:8080/v1';

export const PROVIDER_TYPES: ReadonlyArray<ProviderType> = [
  'gemini',
  'openai',
  'openai-compatible',
];

export const CUSTOM_ENDPOINT_PRESETS: ReadonlyArray<{
  label: string;
  baseUrl: string;
}> = [
  {label: 'llama.cpp / MLX', baseUrl: 'http://localhost:8080/v1'},
  {label: 'vLLM', baseUrl: 'http://localhost:8000/v1'},
  {label: 'Mac mini LAN', baseUrl: 'http://macmini.local:8080/v1'},
];

export const MODEL_PRESETS: ReadonlyArray<{id: string; label: string}> = [
  {id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview (Default)'},
  {id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash'},
  {id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite'},
  {id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash'},
];

export const OPENAI_MODEL_PRESETS: ReadonlyArray<{id: string; label: string}> =
  [
    {id: 'gpt-audio-mini', label: 'GPT Audio Mini (Default)'},
    {id: 'gpt-audio', label: 'GPT Audio'},
    {id: 'gpt-4o-mini-audio-preview', label: 'GPT-4o Mini Audio Preview'},
    {id: 'gpt-4o-audio-preview', label: 'GPT-4o Audio Preview'},
  ];

export const SOURCE_LANG_ORDER: ReadonlyArray<SourceLang> = [
  'auto',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
];

export const SOURCE_LANG_CONFIG: Record<
  SourceLang,
  {name: string; tag: string; shortLabel: string; optionLabel: string}
> = {
  auto: {
    name: 'Auto-detect',
    tag: 'SRC',
    shortLabel: '原',
    optionLabel: 'Auto-detect',
  },
  ja: {
    name: 'Japanese',
    tag: 'JA',
    shortLabel: '日',
    optionLabel: '日本語 (JA)',
  },
  ko: {
    name: 'Korean',
    tag: 'KO',
    shortLabel: '韩',
    optionLabel: '한국어 (KO)',
  },
  es: {
    name: 'Spanish',
    tag: 'ES',
    shortLabel: '西',
    optionLabel: 'Español (ES)',
  },
  fr: {
    name: 'French',
    tag: 'FR',
    shortLabel: '法',
    optionLabel: 'Français (FR)',
  },
  de: {
    name: 'German',
    tag: 'DE',
    shortLabel: '德',
    optionLabel: 'Deutsch (DE)',
  },
};

export const TARGET_LANG_CONFIG: Record<
  TargetLang,
  {name: string; tag: string; shortLabel: string}
> = {
  'zh-CN': {name: 'Simplified Chinese', tag: 'ZH', shortLabel: '中'},
  en: {name: 'English', tag: 'EN', shortLabel: 'EN'},
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  providerType: DEFAULT_PROVIDER_TYPE,
  apiKey: '',
  modelId: DEFAULT_MODEL_ID,
  openaiApiKey: '',
  openaiModelId: DEFAULT_OPENAI_MODEL_ID,
  customBaseUrl: DEFAULT_CUSTOM_BASE_URL,
  customApiKey: '',
  customModelId: '',
  sourceLang: 'auto',
  targetLang: 'zh-CN',
  displayMode: 'bilingual',
  fontSize: 22,
  bgOpacity: 0.78,
  vadThreshold: 0.012,
  overlayPos: {xPercent: 50, yPercent: 88},
};

function hasOwnKey(obj: object, key: unknown): boolean {
  return (
    typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key)
  );
}

/** Returns a supported ProviderType, falling back to the default for unknown values. */
export function normalizeProviderType(value: unknown): ProviderType {
  if (typeof value === 'string') {
    for (const candidate of PROVIDER_TYPES) {
      if (candidate === value) {
        return candidate;
      }
    }
  }
  return DEFAULT_SETTINGS.providerType;
}

/** Returns a supported SourceLang, falling back to the default for unknown values. */
export function normalizeSourceLang(value: unknown): SourceLang {
  return hasOwnKey(SOURCE_LANG_CONFIG, value)
    ? (value as SourceLang)
    : DEFAULT_SETTINGS.sourceLang;
}

/** Returns a supported TargetLang, falling back to the default for unknown values. */
export function normalizeTargetLang(value: unknown): TargetLang {
  return hasOwnKey(TARGET_LANG_CONFIG, value)
    ? (value as TargetLang)
    : DEFAULT_SETTINGS.targetLang;
}

export const AUDIO_CONFIG = {
  TARGET_SAMPLE_RATE: 16000,
  PRE_ROLL_MS: 300,
  DEFAULT_VAD_THRESHOLD: 0.012,
  SILENCE_HANGOVER_MS: 550,
  MIN_CHUNK_MS: 600,
  MAX_CHUNK_MS: 6500,
  HARD_CUT_SEARCH_WINDOW_MS: 1000,
  HARD_CUT_ENERGY_WINDOW_MS: 100,
  HARD_CUT_OVERLAP_MS: 200,
  WORKLET_FRAME_SAMPLES: 320, // 20ms at 16kHz
} as const;

export const API_CONFIG = {
  GEMINI_API_BASE: 'https://generativelanguage.googleapis.com/v1beta',
  OPENAI_API_BASE: 'https://api.openai.com/v1',
  MAX_CONTEXT_ITEMS: 4,
  MAX_CONCURRENCY: 2,
  REQUEST_TIMEOUT_MS: 12000,
  STALE_CHUNK_MS: 10000,
  BACKOFF_BASE_MS: 2000,
  BACKOFF_MAX_MS: 8000,
  MAX_CONSECUTIVE_BAD_REQUESTS: 3,
} as const;

export const OVERLAY_CONFIG = {
  ROOT_ID: 'lang-sub-ext-root',
  AUTO_FADE_MS: 8000,
  MIN_FONT_SIZE: 14,
  MAX_FONT_SIZE: 40,
  FONT_STEP: 2,
} as const;

export interface TokenPricingRates {
  readonly AUDIO_INPUT: number;
  readonly TEXT_INPUT: number;
  readonly TEXT_OUTPUT: number;
}

export const PRICING_USD_PER_MILLION: TokenPricingRates = {
  AUDIO_INPUT: 3.0,
  TEXT_INPUT: 0.75,
  TEXT_OUTPUT: 4.5,
} as const;

export const OPENAI_MODEL_PRICING_USD_PER_MILLION: Record<
  string,
  TokenPricingRates
> = {
  'gpt-audio-mini': {
    AUDIO_INPUT: 10.0,
    TEXT_INPUT: 0.6,
    TEXT_OUTPUT: 2.4,
  },
  'gpt-audio': {
    AUDIO_INPUT: 32.0,
    TEXT_INPUT: 2.5,
    TEXT_OUTPUT: 10.0,
  },
  'gpt-4o-mini-audio-preview': {
    AUDIO_INPUT: 10.0,
    TEXT_INPUT: 0.15,
    TEXT_OUTPUT: 0.6,
  },
  'gpt-4o-audio-preview': {
    AUDIO_INPUT: 40.0,
    TEXT_INPUT: 2.5,
    TEXT_OUTPUT: 10.0,
  },
};

export const AUDIO_TOKENS_PER_SECOND = 32;
export const OPENAI_AUDIO_TOKENS_PER_SECOND = 10;
export const MONTHLY_BUDGET_REFERENCE_USD = 10.0;

export const STORAGE_KEYS = {
  SETTINGS: 'lang_sub_settings',
  MONTHLY_USAGE: 'lang_sub_monthly_usage',
  SESSION_STATE: 'lang_sub_session_state',
  OPENAI_UNSUPPORTED_RESPONSE_FORMAT: 'lang_sub_openai_no_response_format',
} as const;

export const LEGACY_STORAGE_KEYS = {
  SETTINGS: 'jp_sub_settings',
  MONTHLY_USAGE: 'jp_sub_monthly_usage',
} as const;

export function createEmptyUsage(): SessionUsage {
  return {
    audioSecondsSent: 0,
    requestCount: 0,
    promptTokens: 0,
    candidatesTokens: 0,
    estimatedCostUsd: 0,
  };
}

export function getCurrentMonthKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function createEmptyMonthlyUsage(
  monthKey: string = getCurrentMonthKey(),
): MonthlyUsage {
  return {
    monthKey,
    ...createEmptyUsage(),
  };
}

export function createIdleSessionState(): SessionState {
  return {
    state: 'idle',
    usage: createEmptyUsage(),
  };
}

export function estimateCostUsd(
  params: {
    audioInputTokens: number;
    textInputTokens: number;
    candidatesTokens: number;
  },
  rates: TokenPricingRates = PRICING_USD_PER_MILLION,
): number {
  const audioCost =
    (Math.max(0, params.audioInputTokens) / 1_000_000) * rates.AUDIO_INPUT;
  const textInCost =
    (Math.max(0, params.textInputTokens) / 1_000_000) * rates.TEXT_INPUT;
  const textOutCost =
    (Math.max(0, params.candidatesTokens) / 1_000_000) * rates.TEXT_OUTPUT;
  return audioCost + textInCost + textOutCost;
}

/**
 * Returns whether the given OpenAI model ID matches a known audio pricing table entry.
 */
export function isKnownOpenAIPricingModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return (
    normalized.startsWith('gpt-4o-mini-audio') ||
    normalized.startsWith('gpt-4o-audio') ||
    normalized.startsWith('gpt-audio-mini') ||
    normalized.startsWith('gpt-audio')
  );
}

export function getOpenAIPricingRates(modelId: string): TokenPricingRates {
  const normalized = modelId.trim().toLowerCase();
  if (normalized.startsWith('gpt-4o-mini-audio')) {
    return OPENAI_MODEL_PRICING_USD_PER_MILLION['gpt-4o-mini-audio-preview'];
  }
  if (normalized.startsWith('gpt-4o-audio')) {
    return OPENAI_MODEL_PRICING_USD_PER_MILLION['gpt-4o-audio-preview'];
  }
  if (normalized.startsWith('gpt-audio-mini')) {
    return OPENAI_MODEL_PRICING_USD_PER_MILLION['gpt-audio-mini'];
  }
  if (normalized.startsWith('gpt-audio')) {
    return OPENAI_MODEL_PRICING_USD_PER_MILLION['gpt-audio'];
  }
  // Fall back to the full-tier `gpt-audio` rate so unknown custom models do not understate cost
  return OPENAI_MODEL_PRICING_USD_PER_MILLION['gpt-audio'];
}

export function estimateOpenAICostUsd(
  modelId: string,
  params: {
    audioInputTokens: number;
    textInputTokens: number;
    candidatesTokens: number;
  },
): number {
  return estimateCostUsd(params, getOpenAIPricingRates(modelId));
}
