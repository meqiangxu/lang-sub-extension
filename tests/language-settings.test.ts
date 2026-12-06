import {describe, expect, it} from 'vitest';
import {getDisplaySourceText} from '../src/content/overlay';
import {
  DEFAULT_SETTINGS,
  normalizeSourceLang,
  normalizeTargetLang,
} from '../src/shared/constants';
import {mergeSettings} from '../src/shared/storage';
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
