import {
  API_CONFIG,
  SOURCE_LANG_CONFIG,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import type {SourceLang, TargetLang} from '../shared/types';

export interface ContextEntry {
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
}

export interface ContextPushInput {
  sourceText: string;
  translatedText: string;
  detectedLang?: string;
  isSpeech?: boolean;
}

/**
 * Sliding window of recent N transcribed/translated subtitle pairs,
 * formatted as concise text-only continuity context for subsequent Gemini requests.
 */
export class ContextBuffer {
  private readonly maxItems: number;
  private items: ContextEntry[] = [];

  constructor(maxItems: number = API_CONFIG.MAX_CONTEXT_ITEMS) {
    this.maxItems = Math.max(0, Math.floor(maxItems));
  }

  get size(): number {
    return this.items.length;
  }

  push(input: ContextPushInput): void {
    if (this.maxItems === 0) return;
    if (input.isSpeech === false) return;

    const sourceText = input.sourceText.trim();
    const translatedText = input.translatedText.trim();
    if (!sourceText && !translatedText) return;

    const detectedLang = input.detectedLang?.trim().toLowerCase() || undefined;
    this.items.push({
      sourceText,
      translatedText,
      ...(detectedLang ? {detectedLang} : {}),
    });
    if (this.items.length > this.maxItems) {
      this.items.splice(0, this.items.length - this.maxItems);
    }
  }

  getItems(): ReadonlyArray<ContextEntry> {
    return this.items.map(item => ({...item}));
  }

  format(
    sourceLang: SourceLang = 'auto',
    targetLang: TargetLang = 'zh-CN',
  ): string {
    if (this.items.length === 0) return '';

    const defaultSrcTag =
      SOURCE_LANG_CONFIG[sourceLang]?.tag ?? SOURCE_LANG_CONFIG.auto.tag;
    const tgtTag =
      TARGET_LANG_CONFIG[targetLang]?.tag ?? TARGET_LANG_CONFIG['zh-CN'].tag;

    const lines = this.items.map(item => {
      const srcTag =
        sourceLang === 'auto' && item.detectedLang
          ? item.detectedLang.toUpperCase()
          : defaultSrcTag;
      return `- [${srcTag}] ${item.sourceText} -> [${tgtTag}] ${item.translatedText}`;
    });

    return `Recent context (for continuity only, do not re-translate):\n${lines.join('\n')}`;
  }

  clear(): void {
    this.items = [];
  }
}
