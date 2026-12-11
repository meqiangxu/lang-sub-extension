import {
  createEmptyMonthlyUsage,
  createEmptyUsage,
  createIdleSessionState,
  DEFAULT_SETTINGS,
  getCurrentMonthKey,
  LEGACY_STORAGE_KEYS,
  normalizeProviderType,
  normalizeSourceLang,
  normalizeTargetLang,
  STORAGE_KEYS,
} from './constants';
import type {
  ExtensionSettings,
  MonthlyUsage,
  SessionState,
  SessionUsage,
} from './types';

export function mergeSettings(
  base: ExtensionSettings,
  partial?: Partial<ExtensionSettings>,
): ExtensionSettings {
  const merged: ExtensionSettings = partial
    ? {
        ...base,
        ...partial,
        overlayPos: {
          ...base.overlayPos,
          ...(partial.overlayPos ?? {}),
        },
      }
    : {...base, overlayPos: {...base.overlayPos}};
  // Guard against unsupported/corrupted enum or string values in storage
  merged.providerType = normalizeProviderType(merged.providerType);
  merged.apiKey = typeof merged.apiKey === 'string' ? merged.apiKey : '';
  merged.modelId =
    typeof merged.modelId === 'string' && merged.modelId.trim().length > 0
      ? merged.modelId.trim()
      : DEFAULT_SETTINGS.modelId;
  merged.openaiApiKey =
    typeof merged.openaiApiKey === 'string' ? merged.openaiApiKey : '';
  merged.openaiModelId =
    typeof merged.openaiModelId === 'string' &&
    merged.openaiModelId.trim().length > 0
      ? merged.openaiModelId.trim()
      : DEFAULT_SETTINGS.openaiModelId;
  merged.customBaseUrl =
    typeof merged.customBaseUrl === 'string'
      ? merged.customBaseUrl
      : DEFAULT_SETTINGS.customBaseUrl;
  merged.customApiKey =
    typeof merged.customApiKey === 'string' ? merged.customApiKey : '';
  merged.customModelId =
    typeof merged.customModelId === 'string' ? merged.customModelId : '';
  merged.sourceLang = normalizeSourceLang(merged.sourceLang);
  merged.targetLang = normalizeTargetLang(merged.targetLang);
  return merged;
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    LEGACY_STORAGE_KEYS.SETTINGS,
  ]);
  const stored = result[STORAGE_KEYS.SETTINGS] as
    Partial<ExtensionSettings> | undefined;
  if (stored !== undefined) {
    return mergeSettings(DEFAULT_SETTINGS, stored);
  }

  const legacy = result[LEGACY_STORAGE_KEYS.SETTINGS] as
    Partial<ExtensionSettings> | undefined;
  if (legacy !== undefined) {
    const migrated = mergeSettings(DEFAULT_SETTINGS, legacy);
    await chrome.storage.local.set({[STORAGE_KEYS.SETTINGS]: migrated});
    await chrome.storage.local.remove(LEGACY_STORAGE_KEYS.SETTINGS);
    return migrated;
  }

  return mergeSettings(DEFAULT_SETTINGS);
}

export async function saveSettings(
  partial: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const updated = mergeSettings(current, partial);
  await chrome.storage.local.set({[STORAGE_KEYS.SETTINGS]: updated});
  return updated;
}

export async function loadMonthlyUsage(): Promise<MonthlyUsage> {
  const currentMonth = getCurrentMonthKey();
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.MONTHLY_USAGE,
    LEGACY_STORAGE_KEYS.MONTHLY_USAGE,
  ]);
  let stored = result[STORAGE_KEYS.MONTHLY_USAGE] as MonthlyUsage | undefined;
  let fromLegacy = false;
  if (stored === undefined) {
    stored = result[LEGACY_STORAGE_KEYS.MONTHLY_USAGE] as
      MonthlyUsage | undefined;
    fromLegacy = stored !== undefined;
  }

  if (!stored || stored.monthKey !== currentMonth) {
    if (fromLegacy) {
      await chrome.storage.local.remove(LEGACY_STORAGE_KEYS.MONTHLY_USAGE);
    }
    return createEmptyMonthlyUsage(currentMonth);
  }

  const normalized: MonthlyUsage = {
    monthKey: stored.monthKey,
    audioSecondsSent: stored.audioSecondsSent ?? 0,
    requestCount: stored.requestCount ?? 0,
    promptTokens: stored.promptTokens ?? 0,
    candidatesTokens: stored.candidatesTokens ?? 0,
    estimatedCostUsd: stored.estimatedCostUsd ?? 0,
  };

  if (fromLegacy) {
    await chrome.storage.local.set({[STORAGE_KEYS.MONTHLY_USAGE]: normalized});
    await chrome.storage.local.remove(LEGACY_STORAGE_KEYS.MONTHLY_USAGE);
  }

  return normalized;
}

export async function addMonthlyUsageDelta(
  delta: SessionUsage,
): Promise<MonthlyUsage> {
  const current = await loadMonthlyUsage();
  const updated: MonthlyUsage = {
    monthKey: getCurrentMonthKey(),
    audioSecondsSent:
      current.audioSecondsSent + Math.max(0, delta.audioSecondsSent),
    requestCount: current.requestCount + Math.max(0, delta.requestCount),
    promptTokens: current.promptTokens + Math.max(0, delta.promptTokens),
    candidatesTokens:
      current.candidatesTokens + Math.max(0, delta.candidatesTokens),
    estimatedCostUsd:
      current.estimatedCostUsd + Math.max(0, delta.estimatedCostUsd),
  };
  await chrome.storage.local.set({[STORAGE_KEYS.MONTHLY_USAGE]: updated});
  return updated;
}

export async function resetMonthlyUsage(): Promise<MonthlyUsage> {
  const empty = createEmptyMonthlyUsage();
  await chrome.storage.local.set({[STORAGE_KEYS.MONTHLY_USAGE]: empty});
  return empty;
}

export async function loadSessionState(): Promise<SessionState> {
  const result = await chrome.storage.session.get(STORAGE_KEYS.SESSION_STATE);
  const stored = result[STORAGE_KEYS.SESSION_STATE] as SessionState | undefined;
  if (!stored) {
    return createIdleSessionState();
  }
  return {
    state: stored.state ?? 'idle',
    tabId: stored.tabId,
    errorMessage: stored.errorMessage,
    statusBadge: stored.statusBadge,
    usage: {
      ...createEmptyUsage(),
      ...(stored.usage ?? {}),
    },
  };
}

export async function saveSessionState(session: SessionState): Promise<void> {
  await chrome.storage.session.set({[STORAGE_KEYS.SESSION_STATE]: session});
}

export async function resetSessionState(): Promise<SessionState> {
  const idle = createIdleSessionState();
  await saveSessionState(idle);
  return idle;
}

const MAX_CACHED_UNSUPPORTED_RESPONSE_FORMAT_MODELS = 50;

/**
 * Loads OpenAI model IDs known from prior sessions to reject `response_format: json_object`.
 */
export async function loadOpenAIUnsupportedResponseFormatModels(): Promise<
  string[]
> {
  const result = await chrome.storage.local.get(
    STORAGE_KEYS.OPENAI_UNSUPPORTED_RESPONSE_FORMAT,
  );
  const raw = result[STORAGE_KEYS.OPENAI_UNSUPPORTED_RESPONSE_FORMAT];
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

/**
 * Persists an OpenAI model ID that rejected `response_format: json_object` so future sessions skip the retry.
 */
export async function recordOpenAIUnsupportedResponseFormatModel(
  modelId: string,
): Promise<string[]> {
  const trimmed = modelId.trim();
  const current = await loadOpenAIUnsupportedResponseFormatModels();
  if (!trimmed || current.includes(trimmed)) {
    return current;
  }
  const updated = [...current, trimmed].slice(
    -MAX_CACHED_UNSUPPORTED_RESPONSE_FORMAT_MODELS,
  );
  await chrome.storage.local.set({
    [STORAGE_KEYS.OPENAI_UNSUPPORTED_RESPONSE_FORMAT]: updated,
  });
  return updated;
}
