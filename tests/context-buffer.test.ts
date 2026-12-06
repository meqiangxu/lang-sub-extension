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

  it('formats context tags for auto-detect and additional source languages (ko, es, fr, de)', () => {
    const buffer = new ContextBuffer(4);
    buffer.push({
      sourceText: '안녕하세요',
      translatedText: '你好',
      isSpeech: true,
    });

    expect(buffer.format('ko', 'zh-CN')).toContain(
      '- [KO] 안녕하세요 -> [ZH] 你好',
    );
    expect(buffer.format('es', 'en')).toContain(
      '- [ES] 안녕하세요 -> [EN] 你好',
    );
    expect(buffer.format('fr', 'zh-CN')).toContain(
      '- [FR] 안녕하세요 -> [ZH] 你好',
    );
    expect(buffer.format('de', 'en')).toContain(
      '- [DE] 안녕하세요 -> [EN] 你好',
    );
    expect(buffer.format('auto', 'zh-CN')).toContain(
      '- [AUTO] 안녕하세요 -> [ZH] 你好',
    );
    // Default sourceLang is auto
    expect(buffer.format()).toContain('- [AUTO] 안녕하세요 -> [ZH] 你好');
  });
});
