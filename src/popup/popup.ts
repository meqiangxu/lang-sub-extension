import {GeminiProvider, type ModelInfo} from '../core/gemini-provider';
import {
  createEmptyUsage,
  DEFAULT_SETTINGS,
  MODEL_PRESETS,
  MONTHLY_BUDGET_REFERENCE_USD,
  SOURCE_LANG_CONFIG,
  SOURCE_LANG_ORDER,
  STORAGE_KEYS,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import type {
  ActionResponse,
  RuntimeMessage,
  StatusResponse,
} from '../shared/messages';
import {
  loadMonthlyUsage,
  loadSettings,
  resetMonthlyUsage,
} from '../shared/storage';
import type {
  DisplayMode,
  ExtensionSettings,
  MonthlyUsage,
  SessionState,
  SessionUsage,
  SourceLang,
  TargetLang,
} from '../shared/types';

const CUSTOM_MODEL_VALUE = '__custom__';

const els = {
  brandSub: document.getElementById('brand-sub') as HTMLParagraphElement,
  statusPill: document.getElementById('status-pill') as HTMLSpanElement,
  toggleCaptureBtn: document.getElementById(
    'toggle-capture-btn',
  ) as HTMLButtonElement,
  errorBanner: document.getElementById('error-banner') as HTMLDivElement,
  badgeBanner: document.getElementById('badge-banner') as HTMLDivElement,
  apiKeyInput: document.getElementById('api-key-input') as HTMLInputElement,
  toggleKeyBtn: document.getElementById('toggle-key-btn') as HTMLButtonElement,
  testKeyBtn: document.getElementById('test-key-btn') as HTMLButtonElement,
  keyTestStatus: document.getElementById('key-test-status') as HTMLSpanElement,
  modelSelect: document.getElementById('model-select') as HTMLSelectElement,
  refreshModelsBtn: document.getElementById(
    'refresh-models-btn',
  ) as HTMLButtonElement,
  modelCustomInput: document.getElementById(
    'model-custom-input',
  ) as HTMLInputElement,
  sourceLangSelect: document.getElementById(
    'source-lang-select',
  ) as HTMLSelectElement,
  targetLangSelect: document.getElementById(
    'target-lang-select',
  ) as HTMLSelectElement,
  displayModeSelect: document.getElementById(
    'display-mode-select',
  ) as HTMLSelectElement,
  fontSizeRange: document.getElementById('font-size-range') as HTMLInputElement,
  fontSizeVal: document.getElementById('font-size-val') as HTMLSpanElement,
  bgOpacityRange: document.getElementById(
    'bg-opacity-range',
  ) as HTMLInputElement,
  bgOpacityVal: document.getElementById('bg-opacity-val') as HTMLSpanElement,
  vadThresholdRange: document.getElementById(
    'vad-threshold-range',
  ) as HTMLInputElement,
  vadThresholdVal: document.getElementById(
    'vad-threshold-val',
  ) as HTMLSpanElement,
  sessionAudioVal: document.getElementById('session-audio-val') as HTMLElement,
  sessionCostVal: document.getElementById('session-cost-val') as HTMLElement,
  sessionReqVal: document.getElementById('session-req-val') as HTMLElement,
  sessionTokensVal: document.getElementById(
    'session-tokens-val',
  ) as HTMLElement,
  monthlyLabel: document.getElementById('monthly-label') as HTMLSpanElement,
  monthlyCostVal: document.getElementById('monthly-cost-val') as HTMLElement,
  monthlyProgressFill: document.getElementById(
    'monthly-progress-fill',
  ) as HTMLDivElement,
  resetMonthlyBtn: document.getElementById(
    'reset-monthly-btn',
  ) as HTMLButtonElement,
};

let currentSettings: ExtensionSettings = {
  ...DEFAULT_SETTINGS,
  overlayPos: {...DEFAULT_SETTINGS.overlayPos},
};
let currentSession: SessionState = {
  state: 'idle',
  usage: createEmptyUsage(),
};
let availableModels: Array<{id: string; label: string}> = [...MODEL_PRESETS];
let isBusy = false;

function formatDuration(seconds: number): string {
  const totalSec = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatUsd(usd: number): string {
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(3)}`;
}

function formatTokens(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(2)}M`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k`;
  return String(Math.round(total));
}

function showError(message: string | null): void {
  if (!message) {
    els.errorBanner.textContent = '';
    els.errorBanner.classList.add('hidden');
  } else {
    els.errorBanner.textContent = message;
    els.errorBanner.classList.remove('hidden');
  }
}

function showStatusBadge(badge: string | null | undefined): void {
  if (!badge) {
    els.badgeBanner.textContent = '';
    els.badgeBanner.classList.add('hidden');
  } else {
    els.badgeBanner.textContent = badge;
    els.badgeBanner.classList.remove('hidden');
  }
}

function setKeyTestStatus(
  text: string,
  variant: 'ok' | 'err' | 'muted' = 'muted',
): void {
  els.keyTestStatus.textContent = text;
  els.keyTestStatus.className = `inline-status ${variant}`;
}

function renderModelOptions(selectedModelId: string): void {
  els.modelSelect.innerHTML = '';

  const seen = new Set<string>();
  for (const model of availableModels) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.label;
    els.modelSelect.appendChild(opt);
  }

  const customOpt = document.createElement('option');
  customOpt.value = CUSTOM_MODEL_VALUE;
  customOpt.textContent = 'Custom model ID...';
  els.modelSelect.appendChild(customOpt);

  if (seen.has(selectedModelId)) {
    els.modelSelect.value = selectedModelId;
  } else {
    els.modelSelect.value = CUSTOM_MODEL_VALUE;
  }
  els.modelCustomInput.value = selectedModelId;
}

function renderSourceLangOptions(selectedSourceLang: SourceLang): void {
  if (els.sourceLangSelect.options.length === 0) {
    for (const lang of SOURCE_LANG_ORDER) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = SOURCE_LANG_CONFIG[lang].optionLabel;
      els.sourceLangSelect.appendChild(opt);
    }
  }
  els.sourceLangSelect.value = SOURCE_LANG_CONFIG[selectedSourceLang]
    ? selectedSourceLang
    : DEFAULT_SETTINGS.sourceLang;
}

function updateBrandSub(sourceLang: SourceLang, targetLang: TargetLang): void {
  const srcName =
    SOURCE_LANG_CONFIG[sourceLang]?.name ??
    SOURCE_LANG_CONFIG[DEFAULT_SETTINGS.sourceLang].name;
  const tgtTag =
    TARGET_LANG_CONFIG[targetLang]?.tag ??
    TARGET_LANG_CONFIG[DEFAULT_SETTINGS.targetLang].tag;
  els.brandSub.textContent = `Gemini BYOK · ${srcName} → ${tgtTag}`;
}

function renderSettings(settings: ExtensionSettings): void {
  currentSettings = {...settings, overlayPos: {...settings.overlayPos}};
  els.apiKeyInput.value = settings.apiKey;
  renderModelOptions(settings.modelId);
  renderSourceLangOptions(settings.sourceLang);
  els.targetLangSelect.value = settings.targetLang;
  updateBrandSub(settings.sourceLang, settings.targetLang);
  els.displayModeSelect.value = settings.displayMode;

  els.fontSizeRange.value = String(settings.fontSize);
  els.fontSizeVal.textContent = `${settings.fontSize}px`;

  els.bgOpacityRange.value = String(settings.bgOpacity);
  els.bgOpacityVal.textContent = `${Math.round(settings.bgOpacity * 100)}%`;

  els.vadThresholdRange.value = String(settings.vadThreshold);
  els.vadThresholdVal.textContent = settings.vadThreshold.toFixed(3);
}

function renderSessionUsage(usage: SessionUsage): void {
  els.sessionAudioVal.textContent = formatDuration(usage.audioSecondsSent);
  els.sessionCostVal.textContent = formatUsd(usage.estimatedCostUsd);
  els.sessionReqVal.textContent = String(usage.requestCount);
  els.sessionTokensVal.textContent = formatTokens(
    usage.promptTokens + usage.candidatesTokens,
  );
}

function renderMonthlyUsage(monthly: MonthlyUsage): void {
  els.monthlyLabel.textContent = `Month (${monthly.monthKey}): ${formatDuration(monthly.audioSecondsSent)}`;
  els.monthlyCostVal.textContent = `${formatUsd(monthly.estimatedCostUsd)} / $${MONTHLY_BUDGET_REFERENCE_USD.toFixed(2)}`;
  const pct = Math.min(
    100,
    (monthly.estimatedCostUsd / MONTHLY_BUDGET_REFERENCE_USD) * 100,
  );
  els.monthlyProgressFill.style.width = `${pct.toFixed(1)}%`;
}

function renderSessionState(session: SessionState): void {
  currentSession = session;
  renderSessionUsage(session.usage);

  els.statusPill.classList.remove(
    'status-idle',
    'status-capturing',
    'status-error',
  );

  if (session.state === 'capturing') {
    els.statusPill.textContent = 'Capturing';
    els.statusPill.classList.add('status-capturing');
    els.toggleCaptureBtn.textContent = 'Stop Live Subtitles';
    els.toggleCaptureBtn.classList.add('capturing');
    showError(null);
    showStatusBadge(session.statusBadge);
  } else if (session.state === 'error') {
    els.statusPill.textContent = 'Error';
    els.statusPill.classList.add('status-error');
    els.toggleCaptureBtn.textContent = 'Start Live Subtitles';
    els.toggleCaptureBtn.classList.remove('capturing');
    showError(session.errorMessage ?? 'Capture stopped with an error.');
    showStatusBadge(null);
  } else {
    els.statusPill.textContent = 'Idle';
    els.statusPill.classList.add('status-idle');
    els.toggleCaptureBtn.textContent = 'Start Live Subtitles';
    els.toggleCaptureBtn.classList.remove('capturing');
    showStatusBadge(null);
  }
}

async function persistSettings(
  partial: Partial<ExtensionSettings>,
): Promise<void> {
  currentSettings = {
    ...currentSettings,
    ...partial,
    overlayPos: {
      ...currentSettings.overlayPos,
      ...(partial.overlayPos ?? {}),
    },
  };
  try {
    await chrome.runtime.sendMessage({
      type: 'SETTINGS_UPDATED',
      settings: partial,
    } satisfies RuntimeMessage);
  } catch {
    // Ignore transient disconnect
  }
}

function isRestrictedUrl(url?: string): boolean {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

async function getTabMediaStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({targetTabId: tabId}, streamId => {
      const lastErr = chrome.runtime.lastError;
      if (lastErr) {
        reject(new Error(lastErr.message));
        return;
      }
      if (!streamId) {
        reject(new Error('Chrome did not return a tab audio stream ID.'));
        return;
      }
      resolve(streamId);
    });
  });
}

async function handleToggleCapture(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  els.toggleCaptureBtn.disabled = true;

  try {
    if (currentSession.state === 'capturing') {
      await chrome.runtime.sendMessage({
        type: 'STOP_CAPTURE',
      } satisfies RuntimeMessage);
      renderSessionState({state: 'idle', usage: currentSession.usage});
      showError(null);
      return;
    }

    const apiKey = els.apiKeyInput.value.trim();
    const modelId =
      els.modelCustomInput.value.trim() || DEFAULT_SETTINGS.modelId;
    if (!apiKey) {
      showError('Please enter your Gemini API Key first.');
      els.apiKeyInput.focus();
      return;
    }

    // Ensure latest API key and model ID are persisted before starting
    await persistSettings({apiKey, modelId});

    const [activeTab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!activeTab?.id) {
      showError('No active browser tab found.');
      return;
    }
    if (isRestrictedUrl(activeTab.url)) {
      showError(
        'Cannot capture audio on restricted Chrome system pages. Open a video tab first.',
      );
      return;
    }

    showError(null);
    const streamId = await getTabMediaStreamId(activeTab.id);

    const res = (await chrome.runtime.sendMessage({
      type: 'START_CAPTURE',
      tabId: activeTab.id,
      streamId,
    } satisfies RuntimeMessage)) as ActionResponse | undefined;

    if (!res?.ok) {
      showError(res?.error ?? 'Failed to start subtitle capture.');
      return;
    }

    renderSessionState({
      state: 'capturing',
      tabId: activeTab.id,
      usage: createEmptyUsage(),
    });
  } catch (err) {
    showError(
      err instanceof Error ? err.message : 'Failed to start subtitle capture.',
    );
  } finally {
    isBusy = false;
    els.toggleCaptureBtn.disabled = false;
  }
}

async function handleTestKey(): Promise<void> {
  const apiKey = els.apiKeyInput.value.trim();
  const modelId = els.modelCustomInput.value.trim() || DEFAULT_SETTINGS.modelId;
  if (!apiKey) {
    setKeyTestStatus('Enter API Key', 'err');
    return;
  }

  els.testKeyBtn.disabled = true;
  setKeyTestStatus('Testing...', 'muted');
  await persistSettings({apiKey, modelId});

  const provider = new GeminiProvider({apiKey, modelId});
  const result = await provider.testConnection();

  if (result.ok) {
    setKeyTestStatus('Key Valid ✓', 'ok');
    showError(null);
  } else {
    setKeyTestStatus('Invalid', 'err');
    showError(result.error ?? 'API Key validation failed.');
  }

  els.testKeyBtn.disabled = false;
}

async function handleRefreshModels(): Promise<void> {
  const apiKey = els.apiKeyInput.value.trim();
  if (!apiKey) {
    setKeyTestStatus('Enter API Key first', 'err');
    return;
  }

  els.refreshModelsBtn.disabled = true;
  els.refreshModelsBtn.textContent = '...';
  setKeyTestStatus('Fetching models...', 'muted');
  await persistSettings({apiKey});

  try {
    const provider = new GeminiProvider({
      apiKey,
      modelId: els.modelCustomInput.value.trim() || DEFAULT_SETTINGS.modelId,
    });
    const fetched: ModelInfo[] = await provider.listModels();

    const merged = new Map<string, string>();
    for (const preset of MODEL_PRESETS) {
      merged.set(preset.id, preset.label);
    }
    for (const m of fetched) {
      if (!merged.has(m.id)) {
        merged.set(m.id, `${m.displayName} (${m.id})`);
      }
    }

    availableModels = Array.from(merged.entries()).map(([id, label]) => ({
      id,
      label,
    }));
    renderModelOptions(
      els.modelCustomInput.value.trim() || currentSettings.modelId,
    );
    setKeyTestStatus(`${fetched.length} models loaded`, 'ok');
    showError(null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to fetch models.';
    setKeyTestStatus('Fetch failed', 'err');
    showError(msg);
  } finally {
    els.refreshModelsBtn.disabled = false;
    els.refreshModelsBtn.textContent = 'Refresh';
  }
}

function bindEvents(): void {
  els.toggleCaptureBtn.addEventListener('click', () => {
    void handleToggleCapture();
  });

  els.toggleKeyBtn.addEventListener('click', () => {
    const isPassword = els.apiKeyInput.type === 'password';
    els.apiKeyInput.type = isPassword ? 'text' : 'password';
    els.toggleKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
  });

  els.apiKeyInput.addEventListener('change', () => {
    setKeyTestStatus('');
    void persistSettings({apiKey: els.apiKeyInput.value.trim()});
  });

  els.testKeyBtn.addEventListener('click', () => {
    void handleTestKey();
  });

  els.refreshModelsBtn.addEventListener('click', () => {
    void handleRefreshModels();
  });

  els.modelSelect.addEventListener('change', () => {
    const val = els.modelSelect.value;
    if (val === CUSTOM_MODEL_VALUE) {
      els.modelCustomInput.focus();
      return;
    }
    els.modelCustomInput.value = val;
    void persistSettings({modelId: val});
  });

  els.modelCustomInput.addEventListener('change', () => {
    const modelId =
      els.modelCustomInput.value.trim() || DEFAULT_SETTINGS.modelId;
    renderModelOptions(modelId);
    void persistSettings({modelId});
  });

  els.sourceLangSelect.addEventListener('change', () => {
    const sourceLang = els.sourceLangSelect.value as SourceLang;
    updateBrandSub(sourceLang, currentSettings.targetLang);
    void persistSettings({sourceLang});
  });

  els.targetLangSelect.addEventListener('change', () => {
    const targetLang = els.targetLangSelect.value as TargetLang;
    updateBrandSub(currentSettings.sourceLang, targetLang);
    void persistSettings({targetLang});
  });

  els.displayModeSelect.addEventListener('change', () => {
    void persistSettings({
      displayMode: els.displayModeSelect.value as DisplayMode,
    });
  });

  els.fontSizeRange.addEventListener('input', () => {
    const fontSize = Number(els.fontSizeRange.value);
    els.fontSizeVal.textContent = `${fontSize}px`;
    void persistSettings({fontSize});
  });

  els.bgOpacityRange.addEventListener('input', () => {
    const bgOpacity = Number(els.bgOpacityRange.value);
    els.bgOpacityVal.textContent = `${Math.round(bgOpacity * 100)}%`;
    void persistSettings({bgOpacity});
  });

  els.vadThresholdRange.addEventListener('input', () => {
    const vadThreshold = Number(els.vadThresholdRange.value);
    els.vadThresholdVal.textContent = vadThreshold.toFixed(3);
    void persistSettings({vadThreshold});
  });

  els.resetMonthlyBtn.addEventListener('click', () => {
    void resetMonthlyUsage().then(renderMonthlyUsage);
  });

  // Live updates while Popup is open
  chrome.runtime.onMessage.addListener((message: RuntimeMessage) => {
    if (message.type === 'STATUS_UPDATE') {
      const nextBadge =
        message.statusBadge === ''
          ? undefined
          : message.statusBadge !== undefined
            ? message.statusBadge
            : currentSession.statusBadge;
      renderSessionState({
        state: message.state,
        tabId: message.tabId ?? currentSession.tabId,
        errorMessage: message.errorMessage,
        statusBadge: nextBadge,
        usage: message.usage ?? currentSession.usage,
      });
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[STORAGE_KEYS.MONTHLY_USAGE]) {
      void loadMonthlyUsage().then(renderMonthlyUsage);
    }
    if (changes[STORAGE_KEYS.SETTINGS]) {
      void loadSettings().then(updated => {
        // Avoid stomping actively focused text inputs
        if (
          document.activeElement !== els.apiKeyInput &&
          document.activeElement !== els.modelCustomInput
        ) {
          renderSettings(updated);
        }
      });
    }
  });
}

async function init(): Promise<void> {
  bindEvents();

  const [settings, monthlyFallback] = await Promise.all([
    loadSettings(),
    loadMonthlyUsage(),
  ]);
  renderSettings(settings);
  renderMonthlyUsage(monthlyFallback);

  try {
    const status = (await chrome.runtime.sendMessage({
      type: 'GET_STATUS',
    } satisfies RuntimeMessage)) as StatusResponse | undefined;
    if (status) {
      renderSessionState(status.session);
      renderMonthlyUsage(status.monthlyUsage);
    }
  } catch {
    // Fallback to idle state if SW wakes up cleanly on next message
  }
}

void init();
