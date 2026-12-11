import type {
  DisplayMode,
  ExtensionSettings,
  MonthlyUsage,
  SessionState,
  SessionUsage,
  TargetLang,
} from './types';

export type {
  DisplayMode,
  ExtensionSettings,
  MonthlyUsage,
  SessionState,
  SessionUsage,
  TargetLang,
};

export type RuntimeMessage =
  // Popup -> SW
  | {type: 'START_CAPTURE'; tabId: number; streamId: string}
  | {type: 'STOP_CAPTURE'}
  | {type: 'GET_STATUS'}
  | {type: 'SETTINGS_UPDATED'; settings: Partial<ExtensionSettings>}
  // SW -> Offscreen
  | {
      type: 'OFFSCREEN_START';
      tabId: number;
      streamId: string;
      settings: ExtensionSettings;
      openaiUnsupportedResponseFormatModels?: string[];
    }
  | {type: 'OFFSCREEN_STOP'}
  | {type: 'OFFSCREEN_UPDATE_SETTINGS'; settings: Partial<ExtensionSettings>}
  // Offscreen -> SW
  | {type: 'OPENAI_RESPONSE_FORMAT_UNSUPPORTED'; modelId: string}
  // Offscreen -> SW -> Content / Popup
  | {
      type: 'SUBTITLE_UPDATE';
      tabId: number;
      seq: number;
      sourceText: string;
      translatedText: string;
      detectedLang?: string;
      latencyMs: number;
    }
  | {
      type: 'STATUS_UPDATE';
      state: 'idle' | 'capturing' | 'error';
      tabId?: number;
      errorMessage?: string;
      statusBadge?: string;
      usage?: SessionUsage;
    };

export interface StatusResponse {
  session: SessionState;
  monthlyUsage: MonthlyUsage;
}

export interface ActionResponse {
  ok: boolean;
  error?: string;
}
