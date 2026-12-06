import {afterEach, describe, expect, it} from 'vitest';
import {getDisplaySourceText} from '../src/content/overlay';
import {
  DEFAULT_SETTINGS,
  getCurrentMonthKey,
  LEGACY_STORAGE_KEYS,
  normalizeSourceLang,
  normalizeTargetLang,
  STORAGE_KEYS,
} from '../src/shared/constants';
import {
  loadMonthlyUsage,
  loadSettings,
  mergeSettings,
} from '../src/shared/storage';
import type {ExtensionSettings} from '../src/shared/types';

describe('language normalization', () => {
  it('keeps supported source and target languages', () => {
    for (const lang of ['auto', 'ja', 'ko', 'es', 'fr', 'de']) {
      expect(normalizeSourceLang(lang)).toBe(lang);
    }
    expect(normalizeTargetLang('zh-CN')).toBe('zh-CN');
    expect(normalizeTargetLang('en')).toBe('en');
  });

  it('falls back to defaults for unknown, non-string, or prototype keys', () => {
    for (const bad of [
      'xx',
      '',
      undefined,
      null,
      42,
      'toString',
      '__proto__',
    ]) {
      expect(normalizeSourceLang(bad)).toBe(DEFAULT_SETTINGS.sourceLang);
      expect(normalizeTargetLang(bad)).toBe(DEFAULT_SETTINGS.targetLang);
    }
  });

  it('mergeSettings sanitizes corrupted stored language codes', () => {
    const corrupted = {
      sourceLang: 'pt',
      targetLang: 'xx',
    } as unknown as Partial<ExtensionSettings>;
    const merged = mergeSettings(DEFAULT_SETTINGS, corrupted);
    expect(merged.sourceLang).toBe('auto');
    expect(merged.targetLang).toBe('zh-CN');

    const valid = mergeSettings(DEFAULT_SETTINGS, {
      sourceLang: 'ko',
      targetLang: 'en',
    });
    expect(valid.sourceLang).toBe('ko');
    expect(valid.targetLang).toBe('en');
  });
});

describe('overlay getDisplaySourceText', () => {
  it('shows the source line when it differs from the translation', () => {
    expect(getDisplaySourceText('안녕하세요', '你好')).toBe('안녕하세요');
  });

  it('hides the source line when it duplicates the translation', () => {
    expect(getDisplaySourceText('Hello there', 'Hello there')).toBe('');
    expect(getDisplaySourceText('  Hello   there ', 'hello there')).toBe('');
  });

  it('hides the source line when there is no translation (source is shown as the main line)', () => {
    expect(getDisplaySourceText('こんにちは', '')).toBe('');
  });
});

function installMockChromeStorage(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const local = {
    get: async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) {
          out[key] = store.get(key);
        }
      }
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    remove: async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        store.delete(key);
      }
    },
  };
  (globalThis as unknown as {chrome?: unknown}).chrome = {storage: {local}};
  return store;
}

describe('legacy storage migration', () => {
  afterEach(() => {
    delete (globalThis as unknown as {chrome?: unknown}).chrome;
  });

  it('migrates legacy jp_sub_settings to lang_sub_settings and removes the old key', async () => {
    const store = installMockChromeStorage({
      [LEGACY_STORAGE_KEYS.SETTINGS]: {
        apiKey: 'secret-key',
        sourceLang: 'ja',
        targetLang: 'en',
        fontSize: 28,
        overlayPos: {xPercent: 40, yPercent: 80},
      },
    });

    const loaded = await loadSettings();
    expect(loaded.apiKey).toBe('secret-key');
    expect(loaded.sourceLang).toBe('ja');
    expect(loaded.targetLang).toBe('en');
    expect(loaded.fontSize).toBe(28);
    expect(loaded.overlayPos).toEqual({xPercent: 40, yPercent: 80});
    expect(store.has(STORAGE_KEYS.SETTINGS)).toBe(true);
    expect(store.has(LEGACY_STORAGE_KEYS.SETTINGS)).toBe(false);
  });

  it('prefers existing lang_sub_settings over legacy jp_sub_settings', async () => {
    const store = installMockChromeStorage({
      [STORAGE_KEYS.SETTINGS]: {apiKey: 'new-key', sourceLang: 'ko'},
      [LEGACY_STORAGE_KEYS.SETTINGS]: {apiKey: 'old-key', sourceLang: 'ja'},
    });

    const loaded = await loadSettings();
    expect(loaded.apiKey).toBe('new-key');
    expect(loaded.sourceLang).toBe('ko');
    expect((store.get(STORAGE_KEYS.SETTINGS) as ExtensionSettings).apiKey).toBe(
      'new-key',
    );
  });

  it('migrates current-month legacy jp_sub_monthly_usage and removes the old key', async () => {
    const monthKey = getCurrentMonthKey();
    const store = installMockChromeStorage({
      [LEGACY_STORAGE_KEYS.MONTHLY_USAGE]: {
        monthKey,
        audioSecondsSent: 120,
        requestCount: 25,
        promptTokens: 5000,
        candidatesTokens: 1200,
        estimatedCostUsd: 0.04,
      },
    });

    const usage = await loadMonthlyUsage();
    expect(usage).toEqual({
      monthKey,
      audioSecondsSent: 120,
      requestCount: 25,
      promptTokens: 5000,
      candidatesTokens: 1200,
      estimatedCostUsd: 0.04,
    });
    expect(store.has(STORAGE_KEYS.MONTHLY_USAGE)).toBe(true);
    expect(store.has(LEGACY_STORAGE_KEYS.MONTHLY_USAGE)).toBe(false);
  });

  it('drops stale previous-month legacy usage and returns empty current-month usage', async () => {
    const store = installMockChromeStorage({
      [LEGACY_STORAGE_KEYS.MONTHLY_USAGE]: {
        monthKey: '1999-01',
        audioSecondsSent: 99,
        requestCount: 10,
        promptTokens: 1000,
        candidatesTokens: 200,
        estimatedCostUsd: 0.01,
      },
    });

    const usage = await loadMonthlyUsage();
    expect(usage.monthKey).toBe(getCurrentMonthKey());
    expect(usage.requestCount).toBe(0);
    expect(store.has(LEGACY_STORAGE_KEYS.MONTHLY_USAGE)).toBe(false);
  });
});
