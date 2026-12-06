import {
  createEmptyMonthlyUsage,
  createEmptyUsage,
  createIdleSessionState,
  DEFAULT_SETTINGS,
  getCurrentMonthKey,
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
  // Guard against unsupported/corrupted language codes in storage
  merged.sourceLang = normalizeSourceLang(merged.sourceLang);
  merged.targetLang = normalizeTargetLang(merged.targetLang);
  return merged;
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const stored = result[STORAGE_KEYS.SETTINGS] as
    Partial<ExtensionSettings> | undefined;
  return mergeSettings(DEFAULT_SETTINGS, stored);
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
  const result = await chrome.storage.local.get(STORAGE_KEYS.MONTHLY_USAGE);
  const stored = result[STORAGE_KEYS.MONTHLY_USAGE] as MonthlyUsage | undefined;
  if (!stored || stored.monthKey !== currentMonth) {
    return createEmptyMonthlyUsage(currentMonth);
  }
  return {
    monthKey: stored.monthKey,
    audioSecondsSent: stored.audioSecondsSent ?? 0,
    requestCount: stored.requestCount ?? 0,
    promptTokens: stored.promptTokens ?? 0,
    candidatesTokens: stored.candidatesTokens ?? 0,
    estimatedCostUsd: stored.estimatedCostUsd ?? 0,
  };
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
