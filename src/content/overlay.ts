import {
  DEFAULT_SETTINGS,
  OVERLAY_CONFIG,
  SOURCE_LANG_CONFIG,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import type {
  DisplayMode,
  ExtensionSettings,
  OverlayPosition,
} from '../shared/types';

export interface OverlayCallbacks {
  onSettingsChange: (partial: Partial<ExtensionSettings>) => void;
}

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif !important;
}

.lang-sub-box {
  position: fixed;
  left: 50%;
  top: 88%;
  transform: translate(-50%, -50%);
  max-width: min(84vw, 920px);
  min-width: 180px;
  padding: 10px 18px 11px;
  border-radius: 12px;
  background: rgba(12, 12, 16, var(--lang-sub-bg-opacity, 0.78));
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  color: #ffffff;
  text-align: center;
  user-select: none;
  pointer-events: auto;
  cursor: grab;
  transition: opacity 280ms ease, transform 120ms ease;
  opacity: 0;
  visibility: hidden;
}

.lang-sub-box.visible {
  opacity: 1;
  visibility: visible;
}

.lang-sub-box.faded {
  opacity: 0;
  pointer-events: none;
}

.lang-sub-box.hidden-by-user {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}

.lang-sub-box.dragging {
  cursor: grabbing;
  transition: none;
  border-color: rgba(96, 195, 255, 0.65);
}

.lang-sub-controls {
  position: absolute;
  bottom: calc(100% + 4px);
  right: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: 8px;
  background: rgba(18, 18, 24, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  opacity: 0;
  pointer-events: none;
  transition: opacity 160ms ease;
}

.lang-sub-controls::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 8px;
}

.lang-sub-box:hover .lang-sub-controls,
.lang-sub-controls:hover {
  opacity: 1;
  pointer-events: auto;
}

.lang-sub-btn {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: #f1f5f9;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  padding: 5px 7px;
  border-radius: 5px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.lang-sub-btn:hover {
  background: rgba(96, 195, 255, 0.28);
  color: #ffffff;
}

.lang-sub-btn-close:hover {
  background: rgba(239, 68, 68, 0.45);
}

.lang-sub-translated {
  font-size: var(--lang-sub-font-size, 22px);
  font-weight: 600;
  line-height: 1.38;
  letter-spacing: 0.01em;
  color: #ffffff;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.9), 0 0 2px rgba(0, 0, 0, 0.95);
  word-break: break-word;
}

.lang-sub-source {
  margin-top: 4px;
  font-size: var(--lang-sub-source-size, 14px);
  font-weight: 400;
  line-height: 1.35;
  color: rgba(226, 232, 240, 0.84);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  word-break: break-word;
}

.lang-sub-box.translation-only .lang-sub-source,
.lang-sub-source:empty {
  display: none;
}

.lang-sub-meta-row {
  display: flex;
  justify-content: center;
  gap: 8px;
  margin-bottom: 5px;
}

.lang-sub-meta-row:empty {
  display: none;
}

.lang-sub-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.lang-sub-badge-warn {
  background: rgba(245, 158, 11, 0.22);
  border: 1px solid rgba(251, 191, 36, 0.5);
  color: #fde68a;
}

.lang-sub-badge-info {
  background: rgba(56, 189, 248, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.45);
  color: #bae6fd;
}

.lang-sub-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(153, 27, 27, 0.85);
  border: 1px solid rgba(248, 113, 113, 0.55);
  color: #fee2e2;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
}

.lang-sub-toast {
  position: fixed;
  left: 50%;
  top: 24px;
  transform: translateX(-50%);
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 500;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms ease;
}

.lang-sub-toast.show {
  opacity: 1;
}
`;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function normalizeForCompare(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Returns the source line to render beneath the translation, or '' when it
 * would just duplicate the translation (e.g. auto-detect on speech that is
 * already in the target language).
 */
export function getDisplaySourceText(
  sourceText: string,
  translatedText: string,
): string {
  if (!translatedText.trim()) return '';
  if (normalizeForCompare(sourceText) === normalizeForCompare(translatedText)) {
    return '';
  }
  return sourceText;
}

export class SubtitleOverlay {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly box: HTMLDivElement;
  private readonly metaRow: HTMLDivElement;
  private readonly translatedEl: HTMLDivElement;
  private readonly sourceEl: HTMLDivElement;
  private readonly modeBtn: HTMLButtonElement;
  private readonly toastEl: HTMLDivElement;

  private settings: ExtensionSettings = {
    ...DEFAULT_SETTINGS,
    overlayPos: {...DEFAULT_SETTINGS.overlayPos},
  };
  private callbacks: OverlayCallbacks;

  private isSessionActive = false;
  private userHidden = false;
  private hasSubtitle = false;
  private lastSeq = 0;
  private lastDetectedLang: string | null = null;
  private activeErrorMessage: string | null = null;
  private activeStatusBadge: string | null = null;

  private autoFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  private dragging = false;
  private dragPointerId: number | null = null;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private dragMoved = false;

  private readonly boundUpdateHostParent: () => void;
  private readonly boundKeydown: (e: KeyboardEvent) => void;

  constructor(callbacks: OverlayCallbacks) {
    this.callbacks = callbacks;

    // Remove any stale root if present before creating a clean host
    const existing = document.getElementById(OVERLAY_CONFIG.ROOT_ID);
    existing?.remove();

    this.host = document.createElement('div');
    this.host.id = OVERLAY_CONFIG.ROOT_ID;
    this.host.style.position = 'fixed';
    this.host.style.zIndex = '2147483647';
    this.host.style.pointerEvents = 'none';
    this.host.style.inset = '0';

    this.shadow = this.host.attachShadow({mode: 'open'});

    const style = document.createElement('style');
    style.textContent = OVERLAY_STYLES;

    this.box = document.createElement('div');
    this.box.className = 'lang-sub-box';
    this.box.setAttribute('role', 'region');
    this.box.setAttribute('aria-live', 'polite');
    this.box.setAttribute('aria-label', 'Live Video Subtitles');

    // Quick hover controls
    const controls = document.createElement('div');
    controls.className = 'lang-sub-controls';

    const fontDownBtn = document.createElement('button');
    fontDownBtn.type = 'button';
    fontDownBtn.className = 'lang-sub-btn';
    fontDownBtn.textContent = 'A-';
    fontDownBtn.title = 'Decrease font size';
    fontDownBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.adjustFontSize(-OVERLAY_CONFIG.FONT_STEP);
    });

    const fontUpBtn = document.createElement('button');
    fontUpBtn.type = 'button';
    fontUpBtn.className = 'lang-sub-btn';
    fontUpBtn.textContent = 'A+';
    fontUpBtn.title = 'Increase font size';
    fontUpBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.adjustFontSize(OVERLAY_CONFIG.FONT_STEP);
    });

    this.modeBtn = document.createElement('button');
    this.modeBtn.type = 'button';
    this.modeBtn.className = 'lang-sub-btn';
    this.modeBtn.title = 'Toggle bilingual / translation-only mode';
    this.modeBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.toggleDisplayMode();
    });

    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'lang-sub-btn lang-sub-btn-close';
    hideBtn.textContent = '×';
    hideBtn.title = 'Hide subtitles (Alt+S to restore)';
    hideBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.setUserHidden(true, true);
    });

    controls.append(fontDownBtn, fontUpBtn, this.modeBtn, hideBtn);

    this.metaRow = document.createElement('div');
    this.metaRow.className = 'lang-sub-meta-row';

    this.translatedEl = document.createElement('div');
    this.translatedEl.className = 'lang-sub-translated';

    this.sourceEl = document.createElement('div');
    this.sourceEl.className = 'lang-sub-source';

    this.box.append(controls, this.metaRow, this.translatedEl, this.sourceEl);

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'lang-sub-toast';

    this.shadow.append(style, this.box, this.toastEl);

    this.setupDragListeners();

    this.boundUpdateHostParent = () => this.updateHostParent();
    this.boundKeydown = (e: KeyboardEvent) => this.handleKeydown(e);

    document.addEventListener('fullscreenchange', this.boundUpdateHostParent);
    document.addEventListener(
      'webkitfullscreenchange',
      this.boundUpdateHostParent,
    );
    window.addEventListener('keydown', this.boundKeydown, true);

    this.updateHostParent();
    this.applyVisualSettings();
  }

  updateHostParent(): void {
    const webkitDoc = document as Document & {
      webkitFullscreenElement?: Element | null;
    };
    const targetParent =
      document.fullscreenElement ||
      webkitDoc.webkitFullscreenElement ||
      document.documentElement;
    if (targetParent && this.host.parentElement !== targetParent) {
      targetParent.appendChild(this.host);
    }
  }

  applySettings(partial: Partial<ExtensionSettings>): void {
    const sourceChanged =
      partial.sourceLang !== undefined &&
      partial.sourceLang !== this.settings.sourceLang;
    this.settings = {
      ...this.settings,
      ...partial,
      overlayPos: {
        ...this.settings.overlayPos,
        ...(partial.overlayPos ?? {}),
      },
    };
    if (sourceChanged) {
      this.lastDetectedLang = null;
      if (
        this.isSessionActive &&
        !this.hasSubtitle &&
        !this.activeStatusBadge &&
        this.box.classList.contains('visible') &&
        !this.box.classList.contains('faded')
      ) {
        this.renderListeningBadge();
      }
    }
    this.applyVisualSettings();
  }

  private renderListeningBadge(): void {
    this.translatedEl.textContent = '';
    this.sourceEl.textContent = '';
    this.metaRow.innerHTML = '';
    const listening = document.createElement('span');
    listening.className = 'lang-sub-badge lang-sub-badge-info';
    const srcCfg =
      SOURCE_LANG_CONFIG[this.settings.sourceLang] ?? SOURCE_LANG_CONFIG.auto;
    listening.textContent =
      this.settings.sourceLang === 'auto'
        ? 'Listening for speech...'
        : `Listening for ${srcCfg.name} speech...`;
    this.metaRow.appendChild(listening);
  }

  setCapturingState(statusBadge?: string): void {
    this.updateHostParent();
    this.isSessionActive = true;
    this.activeErrorMessage = null;

    if (statusBadge === '') {
      this.activeStatusBadge = null;
    } else if (statusBadge !== undefined) {
      this.activeStatusBadge = statusBadge;
    }

    this.renderMetaRow();

    if (!this.hasSubtitle && !this.activeStatusBadge) {
      this.renderListeningBadge();
      this.showBox(true);
      this.scheduleAutoFade(4000);
    } else if (this.activeStatusBadge) {
      this.showBox(true);
    }
  }

  setIdleState(): void {
    this.isSessionActive = false;
    this.hasSubtitle = false;
    this.lastSeq = 0;
    this.lastDetectedLang = null;
    this.activeErrorMessage = null;
    this.activeStatusBadge = null;
    this.clearAutoFade();
    this.translatedEl.textContent = '';
    this.sourceEl.textContent = '';
    this.metaRow.innerHTML = '';
    this.box.classList.remove('visible', 'faded');
    this.updateModeButtonLabel();
  }

  showError(message: string): void {
    this.updateHostParent();
    this.isSessionActive = false;
    this.activeErrorMessage = message;
    this.activeStatusBadge = null;
    this.clearAutoFade();

    this.translatedEl.textContent = '';
    this.sourceEl.textContent = '';
    this.metaRow.innerHTML = '';

    const banner = document.createElement('div');
    banner.className = 'lang-sub-error';

    const text = document.createElement('span');
    text.textContent = `Live Subtitles: ${message}`;

    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'lang-sub-btn lang-sub-btn-close';
    dismiss.textContent = '×';
    dismiss.addEventListener('click', e => {
      e.stopPropagation();
      this.activeErrorMessage = null;
      this.box.classList.remove('visible');
    });

    banner.append(text, dismiss);
    this.metaRow.appendChild(banner);
    this.userHidden = false;
    this.box.classList.remove('hidden-by-user', 'faded');
    this.box.classList.add('visible');
  }

  showSubtitle(payload: {
    seq: number;
    sourceText: string;
    translatedText: string;
    detectedLang?: string;
  }): void {
    if (payload.seq < this.lastSeq) {
      return;
    }
    this.lastSeq = payload.seq;
    this.isSessionActive = true;
    this.hasSubtitle = true;
    this.activeErrorMessage = null;
    if (payload.detectedLang) {
      this.lastDetectedLang = payload.detectedLang.trim().toLowerCase();
      this.updateModeButtonLabel();
    }
    this.updateHostParent();

    this.renderMetaRow();
    this.translatedEl.textContent =
      payload.translatedText || payload.sourceText;
    this.sourceEl.textContent = getDisplaySourceText(
      payload.sourceText,
      payload.translatedText,
    );

    this.showBox(false);
    this.scheduleAutoFade(OVERLAY_CONFIG.AUTO_FADE_MS);
  }

  private renderMetaRow(): void {
    this.metaRow.innerHTML = '';
    if (this.activeStatusBadge) {
      const badge = document.createElement('span');
      badge.className = 'lang-sub-badge lang-sub-badge-warn';
      badge.textContent = this.activeStatusBadge;
      this.metaRow.appendChild(badge);
    }
  }

  private showBox(keepExistingFade: boolean): void {
    this.box.classList.add('visible');
    if (!keepExistingFade) {
      this.box.classList.remove('faded');
    }
    if (this.userHidden) {
      this.box.classList.add('hidden-by-user');
    } else {
      this.box.classList.remove('hidden-by-user');
    }
  }

  private scheduleAutoFade(delayMs: number): void {
    this.clearAutoFade();
    this.autoFadeTimer = setTimeout(() => {
      this.autoFadeTimer = null;
      if (!this.activeErrorMessage && !this.dragging) {
        this.box.classList.add('faded');
      }
    }, delayMs);
  }

  private clearAutoFade(): void {
    if (this.autoFadeTimer !== null) {
      clearTimeout(this.autoFadeTimer);
      this.autoFadeTimer = null;
    }
  }

  private applyVisualSettings(): void {
    const fontSize = clamp(
      this.settings.fontSize,
      OVERLAY_CONFIG.MIN_FONT_SIZE,
      OVERLAY_CONFIG.MAX_FONT_SIZE,
    );
    const sourceSize = Math.max(12, Math.round(fontSize * 0.64));
    const opacity = clamp(this.settings.bgOpacity, 0.2, 1.0);

    this.box.style.setProperty('--lang-sub-font-size', `${fontSize}px`);
    this.box.style.setProperty('--lang-sub-source-size', `${sourceSize}px`);
    this.box.style.setProperty('--lang-sub-bg-opacity', String(opacity));

    this.box.classList.toggle(
      'translation-only',
      this.settings.displayMode === 'translation-only',
    );
    this.applyPosition(this.settings.overlayPos);
    this.updateModeButtonLabel();
  }

  private applyPosition(pos: OverlayPosition): void {
    const x = clamp(pos.xPercent, 6, 94);
    const y = clamp(pos.yPercent, 6, 94);
    this.box.style.left = `${x}%`;
    this.box.style.top = `${y}%`;
  }

  private updateModeButtonLabel(): void {
    const tgtCfg =
      TARGET_LANG_CONFIG[this.settings.targetLang] ??
      TARGET_LANG_CONFIG['zh-CN'];
    if (this.settings.displayMode === 'bilingual') {
      const detected =
        this.settings.sourceLang === 'auto' ? this.lastDetectedLang : null;
      const effectiveCfg =
        detected &&
        Object.prototype.hasOwnProperty.call(SOURCE_LANG_CONFIG, detected)
          ? SOURCE_LANG_CONFIG[detected as keyof typeof SOURCE_LANG_CONFIG]
          : (SOURCE_LANG_CONFIG[this.settings.sourceLang] ??
            SOURCE_LANG_CONFIG.auto);
      const srcLabel =
        detected &&
        !Object.prototype.hasOwnProperty.call(SOURCE_LANG_CONFIG, detected)
          ? detected.toUpperCase()
          : this.settings.targetLang === 'zh-CN'
            ? effectiveCfg.shortLabel
            : effectiveCfg.tag;
      this.modeBtn.textContent = `${srcLabel}+${tgtCfg.shortLabel}`;
    } else {
      this.modeBtn.textContent = tgtCfg.shortLabel;
    }
  }

  private adjustFontSize(delta: number): void {
    const nextSize = clamp(
      this.settings.fontSize + delta,
      OVERLAY_CONFIG.MIN_FONT_SIZE,
      OVERLAY_CONFIG.MAX_FONT_SIZE,
    );
    if (nextSize === this.settings.fontSize) return;
    this.settings.fontSize = nextSize;
    this.applyVisualSettings();
    this.callbacks.onSettingsChange({fontSize: nextSize});
  }

  private toggleDisplayMode(): void {
    const nextMode: DisplayMode =
      this.settings.displayMode === 'bilingual'
        ? 'translation-only'
        : 'bilingual';
    this.settings.displayMode = nextMode;
    this.applyVisualSettings();
    this.callbacks.onSettingsChange({displayMode: nextMode});
  }

  private setUserHidden(hidden: boolean, showToast: boolean): void {
    this.userHidden = hidden;
    this.box.classList.toggle('hidden-by-user', hidden);
    if (showToast) {
      this.showToast(
        hidden
          ? 'Subtitles hidden (Alt+S to show)'
          : 'Subtitles visible (Alt+S to hide)',
      );
    }
  }

  private showToast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
    }
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.toastEl.classList.remove('show');
    }, 1800);
  }

  private handleKeydown(e: KeyboardEvent): void {
    // Use e.code === 'KeyS' so Option+S works reliably on macOS as well as Alt+S on Windows/Linux
    if (
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      e.code === 'KeyS'
    ) {
      if (!this.isSessionActive && !this.hasSubtitle) return;
      e.preventDefault();
      this.setUserHidden(!this.userHidden, true);
    }
  }

  private setupDragListeners(): void {
    this.box.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button')) return;

      const rect = this.box.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      this.dragging = true;
      this.dragMoved = false;
      this.dragPointerId = e.pointerId;
      this.dragOffsetX = e.clientX - centerX;
      this.dragOffsetY = e.clientY - centerY;
      this.box.classList.add('dragging');
      this.box.setPointerCapture(e.pointerId);
    });

    this.box.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.dragging || e.pointerId !== this.dragPointerId) return;
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);

      const nextCenterX = e.clientX - this.dragOffsetX;
      const nextCenterY = e.clientY - this.dragOffsetY;

      const xPercent = clamp((nextCenterX / vw) * 100, 6, 94);
      const yPercent = clamp((nextCenterY / vh) * 100, 6, 94);

      this.dragMoved = true;
      this.settings.overlayPos = {
        xPercent: Math.round(xPercent * 10) / 10,
        yPercent: Math.round(yPercent * 10) / 10,
      };
      this.applyPosition(this.settings.overlayPos);
    });

    const endDrag = (e: PointerEvent): void => {
      if (!this.dragging || e.pointerId !== this.dragPointerId) return;
      this.dragging = false;
      this.dragPointerId = null;
      this.box.classList.remove('dragging');
      if (this.box.hasPointerCapture(e.pointerId)) {
        this.box.releasePointerCapture(e.pointerId);
      }
      if (this.dragMoved) {
        this.callbacks.onSettingsChange({
          overlayPos: {...this.settings.overlayPos},
        });
      }
      if (this.hasSubtitle && !this.activeErrorMessage) {
        this.scheduleAutoFade(OVERLAY_CONFIG.AUTO_FADE_MS);
      }
    };

    this.box.addEventListener('pointerup', endDrag);
    this.box.addEventListener('pointercancel', endDrag);
  }
}
