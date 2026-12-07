export type ProviderType = 'gemini' | 'openai-compatible';
export type SourceLang = 'auto' | 'ja' | 'ko' | 'es' | 'fr' | 'de';
export type TargetLang = 'zh-CN' | 'en';
export type DisplayMode = 'bilingual' | 'translation-only';
export type CaptureState = 'idle' | 'capturing' | 'error';

export interface OverlayPosition {
  xPercent: number;
  yPercent: number;
}

export interface ExtensionSettings {
  providerType: ProviderType;
  apiKey: string;
  modelId: string;
  customBaseUrl: string;
  customApiKey: string;
  customModelId: string;
  customTranslateBaseUrl: string;
  customTranslateApiKey: string;
  customTranslateModelId: string;
  sourceLang: SourceLang;
  targetLang: TargetLang;
  displayMode: DisplayMode;
  fontSize: number;
  bgOpacity: number;
  vadThreshold: number;
  overlayPos: OverlayPosition;
}

export interface SubtitleItem {
  seq: number;
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
  isSpeech: boolean;
  timestamp: number;
  latencyMs?: number;
}

export interface SessionUsage {
  audioSecondsSent: number;
  requestCount: number;
  promptTokens: number;
  candidatesTokens: number;
  estimatedCostUsd: number;
}

export interface MonthlyUsage extends SessionUsage {
  monthKey: string;
}

export interface SessionState {
  state: CaptureState;
  tabId?: number;
  errorMessage?: string;
  statusBadge?: string;
  usage: SessionUsage;
}
