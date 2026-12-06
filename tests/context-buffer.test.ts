import {describe, expect, it} from 'vitest';
import {ContextBuffer} from '../src/core/context-buffer';

describe('context-buffer', () => {
  it('caps at max N items using FIFO eviction', () => {
    const buffer = new ContextBuffer(3);

    buffer.push({sourceText: '一', translatedText: '1', isSpeech: true});
    buffer.push({sourceText: '二', translatedText: '2', isSpeech: true});
    buffer.push({sourceText: '三', translatedText: '3', isSpeech: true});
    buffer.push({sourceText: '四', translatedText: '4', isSpeech: true});

    expect(buffer.size).toBe(3);
    expect(buffer.getItems()).toEqual([
      {sourceText: '二', translatedText: '2'},
      {sourceText: '三', translatedText: '3'},
      {sourceText: '四', translatedText: '4'},
    ]);
  });

  it('ignores non-speech and empty entries', () => {
    const buffer = new ContextBuffer(4);

    buffer.push({
      sourceText: 'ノイズ',
      translatedText: '噪音',
      isSpeech: false,
    });
    buffer.push({sourceText: '   ', translatedText: '', isSpeech: true});
    expect(buffer.size).toBe(0);
    expect(buffer.format('ja', 'zh-CN')).toBe('');

    buffer.push({
      sourceText: ' こんにちは ',
      translatedText: ' 你好 ',
      isSpeech: true,
    });
    expect(buffer.size).toBe(1);
    expect(buffer.getItems()).toEqual([
      {sourceText: 'こんにちは', translatedText: '你好'},
    ]);
  });

  it('formats sliding context cleanly for Simplified Chinese and English targets', () => {
    const buffer = new ContextBuffer(4);
    buffer.push({
      sourceText: '昨日の配信見た？',
      translatedText: '你看昨天的直播了吗？',
      isSpeech: true,
    });
    buffer.push({
      sourceText: 'すごく面白かったよ！',
      translatedText: '特别有意思！',
      isSpeech: true,
    });

    const formattedZh = buffer.format('ja', 'zh-CN');
    expect(formattedZh).toBe(
      [
        'Recent context (for continuity only, do not re-translate):',
        '- [JA] 昨日の配信見た？ -> [ZH] 你看昨天的直播了吗？',
        '- [JA] すごく面白かったよ！ -> [ZH] 特别有意思！',
      ].join('\n'),
    );

    const formattedEn = buffer.format('ja', 'en');
    expect(formattedEn).toContain(
      '- [JA] 昨日の配信見た？ -> [EN] 你看昨天的直播了吗？',
    );

    buffer.clear();
    expect(buffer.size).toBe(0);
    expect(buffer.format()).toBe('');
  });

  it('formats context tags for additional source languages (ko, es, fr, de)', () => {
    const cases = [
      {
        sourceLang: 'ko' as const,
        targetLang: 'zh-CN' as const,
        sourceText: '안녕하세요',
        translatedText: '你好',
        expected: '- [KO] 안녕하세요 -> [ZH] 你好',
      },
      {
        sourceLang: 'es' as const,
        targetLang: 'en' as const,
        sourceText: 'Hola a todos',
        translatedText: 'Hello everyone',
        expected: '- [ES] Hola a todos -> [EN] Hello everyone',
      },
      {
        sourceLang: 'fr' as const,
        targetLang: 'zh-CN' as const,
        sourceText: 'Bonjour tout le monde',
        translatedText: '大家好',
        expected: '- [FR] Bonjour tout le monde -> [ZH] 大家好',
      },
      {
        sourceLang: 'de' as const,
        targetLang: 'en' as const,
        sourceText: 'Guten Morgen',
        translatedText: 'Good morning',
        expected: '- [DE] Guten Morgen -> [EN] Good morning',
      },
    ];

    for (const c of cases) {
      const buffer = new ContextBuffer(4);
      buffer.push({
        sourceText: c.sourceText,
        translatedText: c.translatedText,
        isSpeech: true,
      });
      expect(buffer.format(c.sourceLang, c.targetLang)).toContain(c.expected);
    }
  });

  it('uses per-entry detectedLang tags in auto mode and falls back to [SRC]', () => {
    const buffer = new ContextBuffer(4);
    buffer.push({
      sourceText: 'Bonjour tout le monde',
      translatedText: '大家好',
      detectedLang: 'fr',
      isSpeech: true,
    });
    buffer.push({
      sourceText: 'おはようございます',
      translatedText: '早上好',
      isSpeech: true,
    });

    const formatted = buffer.format('auto', 'zh-CN');
    expect(formatted).toContain('- [FR] Bonjour tout le monde -> [ZH] 大家好');
    expect(formatted).toContain('- [SRC] おはようございます -> [ZH] 早上好');
    // Default sourceLang is auto
    expect(buffer.format()).toContain(
      '- [FR] Bonjour tout le monde -> [ZH] 大家好',
    );
  });
});
