import type {RuntimeMessage} from '../shared/messages';
import {loadSettings} from '../shared/storage';
import type {ExtensionSettings} from '../shared/types';
import {SubtitleOverlay} from './overlay';

declare global {
  interface Window {
    __LANG_SUB_EXT_LOADED__?: boolean;
  }
}

(function initContentScript(): void {
  if (window.__LANG_SUB_EXT_LOADED__) {
    return;
  }
  window.__LANG_SUB_EXT_LOADED__ = true;

  const overlay = new SubtitleOverlay({
    onSettingsChange: (partial: Partial<ExtensionSettings>) => {
      chrome.runtime
        .sendMessage({
          type: 'SETTINGS_UPDATED',
          settings: partial,
        } satisfies RuntimeMessage)
        .catch(() => {
          // Ignore if background service worker is temporarily unreachable
        });
    },
  });

  // Load persisted user preferences immediately upon injection
  void loadSettings()
    .then(settings => {
      overlay.applySettings(settings);
    })
    .catch(() => {
      // Fallback to defaults if storage lookup fails
    });

  chrome.runtime.onMessage.addListener((message: RuntimeMessage) => {
    switch (message.type) {
      case 'SUBTITLE_UPDATE':
        overlay.showSubtitle({
          seq: message.seq,
          sourceText: message.sourceText,
          translatedText: message.translatedText,
          detectedLang: message.detectedLang,
        });
        break;

      case 'SETTINGS_UPDATED':
        overlay.applySettings(message.settings);
        break;

      case 'STATUS_UPDATE':
        if (message.state === 'capturing') {
          overlay.setCapturingState(message.statusBadge);
        } else if (message.state === 'error') {
          overlay.showError(
            message.errorMessage ?? 'Capture stopped unexpectedly.',
          );
        } else if (message.state === 'idle') {
          overlay.setIdleState();
        }
        break;

      default:
        break;
    }
  });
})();
