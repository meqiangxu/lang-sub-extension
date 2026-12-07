import {GeminiProvider, type ModelInfo} from '../core/gemini-provider';
import {OpenAICompatibleProvider} from '../core/openai-compatible-provider';
import {
  createEmptyUsage,
  CUSTOM_ENDPOINT_PRESETS,
  CUSTOM_TRANSLATE_ENDPOINT_PRESETS,
  DEFAULT_SETTINGS,
  MODEL_PRESETS,
  MONTHLY_BUDGET_REFERENCE_USD,
  normalizeProviderType,
  SOURCE_LANG_CONFIG,
  SOURCE_LANG_ORDER,
  STORAGE_KEYS,
  TARGET_LANG_CONFIG,
} from '../shared/constants';
import {
  requestOriginPermission,
  requestOriginPermissions,
  validateEndpointBaseUrl,
} from '../shared/endpoint-url';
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
  ProviderType,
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
  providerTypeSelect: document.getElementById(
    'provider-type-select',
  ) as HTMLSelectElement,
  geminiProviderFields: document.getElementById(
    'gemini-provider-fields',
  ) as HTMLDivElement,
  customProviderFields: document.getElementById(
    'custom-provider-fields',
  ) as HTMLDivElement,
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
  customBaseUrlInput: document.getElementById(
    'custom-base-url-input',
  ) as HTMLInputElement,
  testCustomBtn: document.getElementById(
    'test-custom-btn',
  ) as HTMLButtonElement,
  customUrlPresets: document.getElementById(
    'custom-url-presets',
  ) as HTMLDivElement,
  customModelSelect: document.getElementById(
    'custom-model-select',
  ) as HTMLSelectElement,
  refreshCustomModelsBtn: document.getElementById(
    'refresh-custom-models-btn',
  ) as HTMLButtonElement,
  customModelInput: document.getElementById(
    'custom-model-input',
  ) as HTMLInputElement,
  customApiKeyInput: document.getElementById(
    'custom-api-key-input',
  ) as HTMLInputElement,
  customHttpTokenWarning: document.getElementById(
    'custom-http-token-warning',
  ) as HTMLParagraphElement,
  toggleCustomKeyBtn: document.getElementById(
    'toggle-custom-key-btn',
  ) as HTMLButtonElement,
  translateLlmDetails: document.getElementById(
    'translate-llm-details',
  ) as HTMLDetailsElement,
  translateTestStatus: document.getElementById(
    'translate-test-status',
  ) as HTMLSpanElement,
  customTranslateBaseUrlInput: document.getElementById(
    'custom-translate-base-url-input',
  ) as HTMLInputElement,
  testTranslateBtn: document.getElementById(
    'test-translate-btn',
  ) as HTMLButtonElement,
  customTranslateUrlPresets: document.getElementById(
    'custom-translate-url-presets',
  ) as HTMLDivElement,
  customTranslateModelSelect: document.getElementById(
    'custom-translate-model-select',
  ) as HTMLSelectElement,
  refreshTranslateModelsBtn: document.getElementById(
    'refresh-translate-models-btn',
  ) as HTMLButtonElement,
  customTranslateModelInput: document.getElementById(
    'custom-translate-model-input',
  ) as HTMLInputElement,
  customTranslateApiKeyInput: document.getElementById(
    'custom-translate-api-key-input',
  ) as HTMLInputElement,
  customTranslateHttpTokenWarning: document.getElementById(
    'custom-translate-http-token-warning',
  ) as HTMLParagraphElement,
  toggleTranslateKeyBtn: document.getElementById(
    'toggle-translate-key-btn',
  ) as HTMLButtonElement,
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
let availableCustomModels: Array<{id: string; label: string}> = [];
let availableTranslateModels: Array<{id: string; label: string}> = [];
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

function setTranslateTestStatus(
  text: string,
  variant: 'ok' | 'err' | 'muted' = 'muted',
): void {
  els.translateTestStatus.textContent = text;
  els.translateTestStatus.className = `inline-status ${variant}`;
}

function updateHttpTokenWarning(
  baseUrl: string,
  apiKey: string,
  targetEl: HTMLParagraphElement = els.customHttpTokenWarning,
): void {
  const hasToken = apiKey.trim().length > 0;
  const validated = validateEndpointBaseUrl(baseUrl);
  const showWarning =
    hasToken &&
    validated.ok &&
    validated.normalizedUrl.startsWith('http://') &&
    !validated.isLocalhost;
  targetEl.classList.toggle('hidden', !showWarning);
}

function updateCaptureLockedControls(isCapturing: boolean): void {
  const lockTitle = isCapturing
    ? 'Stop live subtitles to change provider or endpoint'
    : '';
  els.providerTypeSelect.disabled = isCapturing;
  els.providerTypeSelect.title = lockTitle;
  els.customBaseUrlInput.disabled = isCapturing;
  els.customBaseUrlInput.title = lockTitle;
  els.customTranslateBaseUrlInput.disabled = isCapturing;
  els.customTranslateBaseUrlInput.title = lockTitle;
  for (const child of [
    ...Array.from(els.customUrlPresets.children),
    ...Array.from(els.customTranslateUrlPresets.children),
  ]) {
    if (child instanceof HTMLButtonElement) {
      child.disabled = isCapturing;
    }
  }
}

function renderCustomUrlPresetChips(): void {
  if (els.customUrlPresets.childElementCount === 0) {
    for (const preset of CUSTOM_ENDPOINT_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-chip';
      btn.textContent = preset.label;
      btn.title = preset.baseUrl;
      btn.disabled = currentSession.state === 'capturing';
      btn.addEventListener('click', () => {
        if (currentSession.state === 'capturing') return;
        els.customBaseUrlInput.value = preset.baseUrl;
        setKeyTestStatus('');
        updateHttpTokenWarning(preset.baseUrl, els.customApiKeyInput.value);
        updateBrandSub(
          currentSettings.providerType,
          preset.baseUrl,
          currentSettings.sourceLang,
          currentSettings.targetLang,
        );
        void persistSettings({customBaseUrl: preset.baseUrl});
      });
      els.customUrlPresets.appendChild(btn);
    }
  }

  if (els.customTranslateUrlPresets.childElementCount === 0) {
    for (const preset of CUSTOM_TRANSLATE_ENDPOINT_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-chip';
      btn.textContent = preset.label;
      btn.title = preset.baseUrl;
      btn.disabled = currentSession.state === 'capturing';
      btn.addEventListener('click', () => {
        if (currentSession.state === 'capturing') return;
        els.customTranslateBaseUrlInput.value = preset.baseUrl;
        setTranslateTestStatus('');
        updateHttpTokenWarning(
          preset.baseUrl,
          els.customTranslateApiKeyInput.value,
          els.customTranslateHttpTokenWarning,
        );
        void persistSettings({customTranslateBaseUrl: preset.baseUrl});
      });
      els.customTranslateUrlPresets.appendChild(btn);
    }
  }
}

function renderProviderVisibility(providerType: ProviderType): void {
  const isCustom = providerType === 'openai-compatible';
  els.providerTypeSelect.value = providerType;
  els.geminiProviderFields.classList.toggle('hidden', isCustom);
  els.customProviderFields.classList.toggle('hidden', !isCustom);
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

function renderCustomModelOptions(selectedModelId: string): void {
  els.customModelSelect.innerHTML = '';

  const seen = new Set<string>();
  for (const model of availableCustomModels) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.label;
    els.customModelSelect.appendChild(opt);
  }

  const customOpt = document.createElement('option');
  customOpt.value = CUSTOM_MODEL_VALUE;
  customOpt.textContent =
    seen.size > 0
      ? 'Manual model ID...'
      : 'Click Refresh or enter Model ID below';
  els.customModelSelect.appendChild(customOpt);

  if (selectedModelId && seen.has(selectedModelId)) {
    els.customModelSelect.value = selectedModelId;
  } else {
    els.customModelSelect.value = CUSTOM_MODEL_VALUE;
  }
  els.customModelInput.value = selectedModelId;
}

function renderTranslateModelOptions(selectedModelId: string): void {
  els.customTranslateModelSelect.innerHTML = '';

  const seen = new Set<string>();
  for (const model of availableTranslateModels) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.label;
    els.customTranslateModelSelect.appendChild(opt);
  }

  const customOpt = document.createElement('option');
  customOpt.value = CUSTOM_MODEL_VALUE;
  customOpt.textContent =
    seen.size > 0
      ? 'Manual model ID...'
      : 'Click Refresh or enter Model ID below';
  els.customTranslateModelSelect.appendChild(customOpt);

  if (selectedModelId && seen.has(selectedModelId)) {
    els.customTranslateModelSelect.value = selectedModelId;
  } else {
    els.customTranslateModelSelect.value = CUSTOM_MODEL_VALUE;
  }
  els.customTranslateModelInput.value = selectedModelId;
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

function updateBrandSub(
  providerType: ProviderType,
  customBaseUrl: string,
  sourceLang: SourceLang,
  targetLang: TargetLang,
): void {
  const srcName =
    SOURCE_LANG_CONFIG[sourceLang]?.name ??
    SOURCE_LANG_CONFIG[DEFAULT_SETTINGS.sourceLang].name;
  const tgtTag =
    TARGET_LANG_CONFIG[targetLang]?.tag ??
    TARGET_LANG_CONFIG[DEFAULT_SETTINGS.targetLang].tag;

  let providerLabel = 'Gemini BYOK';
  if (providerType === 'openai-compatible') {
    const validated = validateEndpointBaseUrl(customBaseUrl);
    if (validated.ok) {
      providerLabel = validated.isLocalhost ? 'Local' : validated.hostLabel;
    } else {
      providerLabel = 'Local / Host';
    }
  }

  els.brandSub.textContent = `${providerLabel} · ${srcName} → ${tgtTag}`;
}

function renderSettings(settings: ExtensionSettings): void {
  currentSettings = {...settings, overlayPos: {...settings.overlayPos}};
  renderCustomUrlPresetChips();
  renderProviderVisibility(settings.providerType);

  els.apiKeyInput.value = settings.apiKey;
  renderModelOptions(settings.modelId);

  els.customBaseUrlInput.value = settings.customBaseUrl;
  els.customApiKeyInput.value = settings.customApiKey;
  updateHttpTokenWarning(settings.customBaseUrl, settings.customApiKey);
  renderCustomModelOptions(settings.customModelId);

  els.customTranslateBaseUrlInput.value = settings.customTranslateBaseUrl;
  els.customTranslateApiKeyInput.value = settings.customTranslateApiKey;
  updateHttpTokenWarning(
    settings.customTranslateBaseUrl,
    settings.customTranslateApiKey,
    els.customTranslateHttpTokenWarning,
  );
  renderTranslateModelOptions(settings.customTranslateModelId);
  if (
    settings.customTranslateBaseUrl.trim() ||
    settings.customTranslateModelId.trim()
  ) {
    els.translateLlmDetails.open = true;
  }

  renderSourceLangOptions(settings.sourceLang);
  els.targetLangSelect.value = settings.targetLang;
  updateBrandSub(
    settings.providerType,
    settings.customBaseUrl,
    settings.sourceLang,
    settings.targetLang,
  );
  els.displayModeSelect.value = settings.displayMode;

  els.fontSizeRange.value = String(settings.fontSize);
  els.fontSizeVal.textContent = `${settings.fontSize}px`;

  els.bgOpacityRange.value = String(settings.bgOpacity);
  els.bgOpacityVal.textContent = `${Math.round(settings.bgOpacity * 100)}%`;

  els.vadThresholdRange.value = String(settings.vadThreshold);
  els.vadThresholdVal.textContent = settings.vadThreshold.toFixed(3);

  renderSessionUsage(currentSession.usage);
}

function renderSessionUsage(usage: SessionUsage): void {
  els.sessionAudioVal.textContent = formatDuration(usage.audioSecondsSent);
  if (
    currentSettings.providerType === 'openai-compatible' &&
    usage.estimatedCostUsd === 0
  ) {
    els.sessionCostVal.textContent = '$0.00 (Self-hosted)';
  } else {
    els.sessionCostVal.textContent = formatUsd(usage.estimatedCostUsd);
  }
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
    updateCaptureLockedControls(true);
    showError(null);
    showStatusBadge(session.statusBadge);
  } else if (session.state === 'error') {
    els.statusPill.textContent = 'Error';
    els.statusPill.classList.add('status-error');
    els.toggleCaptureBtn.textContent = 'Start Live Subtitles';
    els.toggleCaptureBtn.classList.remove('capturing');
    updateCaptureLockedControls(false);
    showError(session.errorMessage ?? 'Capture stopped with an error.');
    showStatusBadge(null);
  } else {
    els.statusPill.textContent = 'Idle';
    els.statusPill.classList.add('status-idle');
    els.toggleCaptureBtn.textContent = 'Start Live Subtitles';
    els.toggleCaptureBtn.classList.remove('capturing');
    updateCaptureLockedControls(false);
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

    const providerType = normalizeProviderType(els.providerTypeSelect.value);

    if (providerType === 'openai-compatible') {
      const rawBaseUrl = els.customBaseUrlInput.value.trim();
      const urlCheck = validateEndpointBaseUrl(rawBaseUrl);
      if (!urlCheck.ok) {
        showError(urlCheck.error);
        els.customBaseUrlInput.focus();
        return;
      }

      const customModelId = els.customModelInput.value.trim();
      if (!customModelId) {
        showError(
          'Please enter or select a Model ID for your local / known-host endpoint.',
        );
        els.customModelInput.focus();
        return;
      }

      const rawTranslateUrl = els.customTranslateBaseUrlInput.value.trim();
      const customTranslateModelId = els.customTranslateModelInput.value.trim();
      let normalizedTranslateUrl = '';
      if (rawTranslateUrl || customTranslateModelId) {
        const translateUrlCheck = validateEndpointBaseUrl(rawTranslateUrl);
        if (!translateUrlCheck.ok) {
          els.translateLlmDetails.open = true;
          showError(`Translation LLM URL: ${translateUrlCheck.error}`);
          els.customTranslateBaseUrlInput.focus();
          return;
        }
        if (!customTranslateModelId) {
          els.translateLlmDetails.open = true;
          showError(
            'Please enter or select a Translation Model ID (or clear the Translation Base URL to disable it).',
          );
          els.customTranslateModelInput.focus();
          return;
        }
        normalizedTranslateUrl = translateUrlCheck.normalizedUrl;
      }

      // Request single-origin (or deduplicated multi-origin) host permissions from the click gesture
      const urlsToGrant = normalizedTranslateUrl
        ? [urlCheck.normalizedUrl, normalizedTranslateUrl]
        : [urlCheck.normalizedUrl];
      const perm = await requestOriginPermissions(urlsToGrant);
      if (!perm.ok) {
        showError(
          perm.error ?? 'Host permission is required for this endpoint.',
        );
        return;
      }

      const customApiKey = els.customApiKeyInput.value.trim();
      const customTranslateApiKey = els.customTranslateApiKeyInput.value.trim();
      els.customBaseUrlInput.value = urlCheck.normalizedUrl;
      els.customTranslateBaseUrlInput.value = normalizedTranslateUrl;
      await persistSettings({
        providerType,
        customBaseUrl: urlCheck.normalizedUrl,
        customModelId,
        customApiKey,
        customTranslateBaseUrl: normalizedTranslateUrl,
        customTranslateModelId,
        customTranslateApiKey,
      });
    } else {
      const apiKey = els.apiKeyInput.value.trim();
      const modelId =
        els.modelCustomInput.value.trim() || DEFAULT_SETTINGS.modelId;
      if (!apiKey) {
        showError('Please enter your Gemini API Key first.');
        els.apiKeyInput.focus();
        return;
      }

      // Ensure latest API key and model ID are persisted before starting
      await persistSettings({providerType, apiKey, modelId});
    }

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
  await persistSettings({providerType: 'gemini', apiKey, modelId});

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
  await persistSettings({providerType: 'gemini', apiKey});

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

async function handleTestCustomEndpoint(): Promise<void> {
  const rawBaseUrl = els.customBaseUrlInput.value.trim();
  const urlCheck = validateEndpointBaseUrl(rawBaseUrl);
  if (!urlCheck.ok) {
    setKeyTestStatus('Invalid URL', 'err');
    showError(urlCheck.error);
    return;
  }

  els.testCustomBtn.disabled = true;
  setKeyTestStatus('Requesting access...', 'muted');

  const perm = await requestOriginPermission(urlCheck.normalizedUrl);
  if (!perm.ok) {
    setKeyTestStatus('Permission denied', 'err');
    showError(perm.error ?? 'Host permission denied.');
    els.testCustomBtn.disabled = false;
    return;
  }

  const customApiKey = els.customApiKeyInput.value.trim();
  const customModelId = els.customModelInput.value.trim();
  els.customBaseUrlInput.value = urlCheck.normalizedUrl;
  updateHttpTokenWarning(urlCheck.normalizedUrl, customApiKey);
  setKeyTestStatus(customModelId ? 'Testing audio...' : 'Testing...', 'muted');

  await persistSettings({
    providerType: 'openai-compatible',
    customBaseUrl: urlCheck.normalizedUrl,
    customApiKey,
    customModelId,
  });

  const provider = new OpenAICompatibleProvider({
    baseUrl: urlCheck.normalizedUrl,
    modelId: customModelId,
    apiKey: customApiKey,
  });
  const result = await provider.testConnection();

  if (result.ok) {
    if (provider.getEndpointMode() === 'whisper-audio') {
      setKeyTestStatus('Whisper ASR ✓', 'ok');
      const hasStage2 =
        els.customTranslateBaseUrlInput.value.trim().length > 0 &&
        els.customTranslateModelInput.value.trim().length > 0;
      if (currentSettings.targetLang !== 'en' && !hasStage2) {
        els.translateLlmDetails.open = true;
        showStatusBadge(
          'Whisper ASR connected: configure Stage 2 · Translation LLM below (e.g. Ollama qwen3.5:9b) for ZH translation, or switch Target to EN.',
        );
      } else {
        showStatusBadge(null);
      }
    } else {
      setKeyTestStatus('Connected ✓', 'ok');
      showStatusBadge(null);
    }
    showError(null);
  } else {
    setKeyTestStatus('Failed', 'err');
    showStatusBadge(null);
    showError(result.error ?? 'Connection test failed.');
  }

  els.testCustomBtn.disabled = false;
}

async function handleTestTranslateEndpoint(): Promise<void> {
  const rawUrl = els.customTranslateBaseUrlInput.value.trim();
  const urlCheck = validateEndpointBaseUrl(rawUrl);
  if (!urlCheck.ok) {
    setTranslateTestStatus('Invalid URL', 'err');
    showError(`Translation LLM URL: ${urlCheck.error}`);
    return;
  }

  els.testTranslateBtn.disabled = true;
  setTranslateTestStatus('Requesting access...', 'muted');

  const perm = await requestOriginPermission(urlCheck.normalizedUrl);
  if (!perm.ok) {
    setTranslateTestStatus('Permission denied', 'err');
    showError(perm.error ?? 'Host permission denied.');
    els.testTranslateBtn.disabled = false;
    return;
  }

  const translateApiKey = els.customTranslateApiKeyInput.value.trim();
  const translateModelId = els.customTranslateModelInput.value.trim();
  els.customTranslateBaseUrlInput.value = urlCheck.normalizedUrl;
  updateHttpTokenWarning(
    urlCheck.normalizedUrl,
    translateApiKey,
    els.customTranslateHttpTokenWarning,
  );
  setTranslateTestStatus(
    translateModelId ? 'Testing LLM...' : 'Testing...',
    'muted',
  );

  await persistSettings({
    customTranslateBaseUrl: urlCheck.normalizedUrl,
    customTranslateApiKey: translateApiKey,
    customTranslateModelId: translateModelId,
  });

  const provider = new OpenAICompatibleProvider({
    baseUrl:
      els.customBaseUrlInput.value.trim() || DEFAULT_SETTINGS.customBaseUrl,
    modelId: els.customModelInput.value.trim(),
    translateBaseUrl: urlCheck.normalizedUrl,
    translateModelId,
    translateApiKey,
  });
  const result = await provider.testTranslateConnection();

  if (result.ok) {
    setTranslateTestStatus('Ready ✓', 'ok');
    showStatusBadge(null);
    showError(null);
  } else {
    setTranslateTestStatus('Failed', 'err');
    showError(result.error ?? 'Translation LLM test failed.');
  }

  els.testTranslateBtn.disabled = false;
}

async function handleRefreshTranslateModels(): Promise<void> {
  const rawUrl = els.customTranslateBaseUrlInput.value.trim();
  const urlCheck = validateEndpointBaseUrl(rawUrl);
  if (!urlCheck.ok) {
    setTranslateTestStatus('Invalid URL', 'err');
    showError(`Translation LLM URL: ${urlCheck.error}`);
    return;
  }

  els.refreshTranslateModelsBtn.disabled = true;
  els.refreshTranslateModelsBtn.textContent = '...';
  setTranslateTestStatus('Requesting access...', 'muted');

  const perm = await requestOriginPermission(urlCheck.normalizedUrl);
  if (!perm.ok) {
    setTranslateTestStatus('Permission denied', 'err');
    showError(perm.error ?? 'Host permission denied.');
    els.refreshTranslateModelsBtn.disabled = false;
    els.refreshTranslateModelsBtn.textContent = 'Refresh';
    return;
  }

  const translateApiKey = els.customTranslateApiKeyInput.value.trim();
  els.customTranslateBaseUrlInput.value = urlCheck.normalizedUrl;
  setTranslateTestStatus('Fetching...', 'muted');

  await persistSettings({
    customTranslateBaseUrl: urlCheck.normalizedUrl,
    customTranslateApiKey: translateApiKey,
  });

  try {
    const provider = new OpenAICompatibleProvider({
      baseUrl:
        els.customBaseUrlInput.value.trim() || DEFAULT_SETTINGS.customBaseUrl,
      modelId: els.customModelInput.value.trim(),
      translateBaseUrl: urlCheck.normalizedUrl,
      translateModelId: els.customTranslateModelInput.value.trim(),
      translateApiKey,
    });
    const fetched: ModelInfo[] = await provider.listTranslateModels();

    availableTranslateModels = fetched.map(m => ({
      id: m.id,
      label: m.displayName === m.id ? m.id : `${m.displayName} (${m.id})`,
    }));

    let selectedModel = els.customTranslateModelInput.value.trim();
    if (!selectedModel && availableTranslateModels.length > 0) {
      selectedModel = availableTranslateModels[0].id;
      await persistSettings({customTranslateModelId: selectedModel});
    }

    renderTranslateModelOptions(selectedModel);
    setTranslateTestStatus(`${fetched.length} loaded`, 'ok');
    showError(null);
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : 'Failed to fetch translation models.';
    setTranslateTestStatus('Fetch failed', 'err');
    showError(msg);
  } finally {
    els.refreshTranslateModelsBtn.disabled = false;
    els.refreshTranslateModelsBtn.textContent = 'Refresh';
  }
}

async function handleRefreshCustomModels(): Promise<void> {
  const rawBaseUrl = els.customBaseUrlInput.value.trim();
  const urlCheck = validateEndpointBaseUrl(rawBaseUrl);
  if (!urlCheck.ok) {
    setKeyTestStatus('Invalid URL', 'err');
    showError(urlCheck.error);
    return;
  }

  els.refreshCustomModelsBtn.disabled = true;
  els.refreshCustomModelsBtn.textContent = '...';
  setKeyTestStatus('Requesting access...', 'muted');

  const perm = await requestOriginPermission(urlCheck.normalizedUrl);
  if (!perm.ok) {
    setKeyTestStatus('Permission denied', 'err');
    showError(perm.error ?? 'Host permission denied.');
    els.refreshCustomModelsBtn.disabled = false;
    els.refreshCustomModelsBtn.textContent = 'Refresh';
    return;
  }

  const customApiKey = els.customApiKeyInput.value.trim();
  els.customBaseUrlInput.value = urlCheck.normalizedUrl;
  setKeyTestStatus('Fetching models...', 'muted');

  await persistSettings({
    providerType: 'openai-compatible',
    customBaseUrl: urlCheck.normalizedUrl,
    customApiKey,
  });

  try {
    const provider = new OpenAICompatibleProvider({
      baseUrl: urlCheck.normalizedUrl,
      modelId: els.customModelInput.value.trim(),
      apiKey: customApiKey,
    });
    const fetched: ModelInfo[] = await provider.listModels();

    availableCustomModels = fetched.map(m => ({
      id: m.id,
      label: m.displayName === m.id ? m.id : `${m.displayName} (${m.id})`,
    }));

    let selectedModel = els.customModelInput.value.trim();
    if (!selectedModel && availableCustomModels.length > 0) {
      selectedModel = availableCustomModels[0].id;
      await persistSettings({customModelId: selectedModel});
    }

    renderCustomModelOptions(selectedModel);
    setKeyTestStatus(`${fetched.length} models loaded`, 'ok');
    showError(null);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Failed to fetch models from host.';
    setKeyTestStatus('Fetch failed', 'err');
    showError(msg);
  } finally {
    els.refreshCustomModelsBtn.disabled = false;
    els.refreshCustomModelsBtn.textContent = 'Refresh';
  }
}

function bindEvents(): void {
  els.toggleCaptureBtn.addEventListener('click', () => {
    void handleToggleCapture();
  });

  els.providerTypeSelect.addEventListener('change', () => {
    if (currentSession.state === 'capturing') {
      els.providerTypeSelect.value = currentSettings.providerType;
      return;
    }
    const providerType = normalizeProviderType(els.providerTypeSelect.value);
    setKeyTestStatus('');
    showError(null);
    renderProviderVisibility(providerType);
    updateBrandSub(
      providerType,
      els.customBaseUrlInput.value.trim(),
      currentSettings.sourceLang,
      currentSettings.targetLang,
    );
    void persistSettings({providerType}).then(() => {
      renderSessionUsage(currentSession.usage);
    });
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

  els.customBaseUrlInput.addEventListener('input', () => {
    updateHttpTokenWarning(
      els.customBaseUrlInput.value,
      els.customApiKeyInput.value,
    );
  });

  els.customBaseUrlInput.addEventListener('change', () => {
    if (currentSession.state === 'capturing') {
      els.customBaseUrlInput.value = currentSettings.customBaseUrl;
      return;
    }
    const raw = els.customBaseUrlInput.value.trim();
    const validated = validateEndpointBaseUrl(raw);
    const nextUrl = validated.ok ? validated.normalizedUrl : raw;
    els.customBaseUrlInput.value = nextUrl;
    setKeyTestStatus('');
    updateHttpTokenWarning(nextUrl, els.customApiKeyInput.value);
    updateBrandSub(
      currentSettings.providerType,
      nextUrl,
      currentSettings.sourceLang,
      currentSettings.targetLang,
    );
    void persistSettings({customBaseUrl: nextUrl});
  });

  els.testCustomBtn.addEventListener('click', () => {
    void handleTestCustomEndpoint();
  });

  els.refreshCustomModelsBtn.addEventListener('click', () => {
    void handleRefreshCustomModels();
  });

  els.customModelSelect.addEventListener('change', () => {
    const val = els.customModelSelect.value;
    if (val === CUSTOM_MODEL_VALUE) {
      els.customModelInput.focus();
      return;
    }
    els.customModelInput.value = val;
    void persistSettings({customModelId: val});
  });

  els.customModelInput.addEventListener('change', () => {
    const customModelId = els.customModelInput.value.trim();
    renderCustomModelOptions(customModelId);
    void persistSettings({customModelId});
  });

  els.toggleCustomKeyBtn.addEventListener('click', () => {
    const isPassword = els.customApiKeyInput.type === 'password';
    els.customApiKeyInput.type = isPassword ? 'text' : 'password';
    els.toggleCustomKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
  });

  els.customApiKeyInput.addEventListener('input', () => {
    updateHttpTokenWarning(
      els.customBaseUrlInput.value,
      els.customApiKeyInput.value,
    );
  });

  els.customApiKeyInput.addEventListener('change', () => {
    const trimmed = els.customApiKeyInput.value.trim();
    setKeyTestStatus('');
    updateHttpTokenWarning(els.customBaseUrlInput.value, trimmed);
    void persistSettings({customApiKey: trimmed});
  });

  els.customTranslateBaseUrlInput.addEventListener('input', () => {
    updateHttpTokenWarning(
      els.customTranslateBaseUrlInput.value,
      els.customTranslateApiKeyInput.value,
      els.customTranslateHttpTokenWarning,
    );
  });

  els.customTranslateBaseUrlInput.addEventListener('change', () => {
    if (currentSession.state === 'capturing') {
      els.customTranslateBaseUrlInput.value =
        currentSettings.customTranslateBaseUrl;
      return;
    }
    const raw = els.customTranslateBaseUrlInput.value.trim();
    const validated = raw ? validateEndpointBaseUrl(raw) : null;
    const nextUrl = validated?.ok ? validated.normalizedUrl : raw;
    els.customTranslateBaseUrlInput.value = nextUrl;
    setTranslateTestStatus('');
    updateHttpTokenWarning(
      nextUrl,
      els.customTranslateApiKeyInput.value,
      els.customTranslateHttpTokenWarning,
    );
    void persistSettings({customTranslateBaseUrl: nextUrl});
  });

  els.testTranslateBtn.addEventListener('click', () => {
    void handleTestTranslateEndpoint();
  });

  els.refreshTranslateModelsBtn.addEventListener('click', () => {
    void handleRefreshTranslateModels();
  });

  els.customTranslateModelSelect.addEventListener('change', () => {
    const val = els.customTranslateModelSelect.value;
    if (val === CUSTOM_MODEL_VALUE) {
      els.customTranslateModelInput.focus();
      return;
    }
    els.customTranslateModelInput.value = val;
    void persistSettings({customTranslateModelId: val});
  });

  els.customTranslateModelInput.addEventListener('change', () => {
    const customTranslateModelId = els.customTranslateModelInput.value.trim();
    renderTranslateModelOptions(customTranslateModelId);
    void persistSettings({customTranslateModelId});
  });

  els.toggleTranslateKeyBtn.addEventListener('click', () => {
    const isPassword = els.customTranslateApiKeyInput.type === 'password';
    els.customTranslateApiKeyInput.type = isPassword ? 'text' : 'password';
    els.toggleTranslateKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
  });

  els.customTranslateApiKeyInput.addEventListener('input', () => {
    updateHttpTokenWarning(
      els.customTranslateBaseUrlInput.value,
      els.customTranslateApiKeyInput.value,
      els.customTranslateHttpTokenWarning,
    );
  });

  els.customTranslateApiKeyInput.addEventListener('change', () => {
    const trimmed = els.customTranslateApiKeyInput.value.trim();
    setTranslateTestStatus('');
    updateHttpTokenWarning(
      els.customTranslateBaseUrlInput.value,
      trimmed,
      els.customTranslateHttpTokenWarning,
    );
    void persistSettings({customTranslateApiKey: trimmed});
  });

  els.sourceLangSelect.addEventListener('change', () => {
    const sourceLang = els.sourceLangSelect.value as SourceLang;
    updateBrandSub(
      currentSettings.providerType,
      currentSettings.customBaseUrl,
      sourceLang,
      currentSettings.targetLang,
    );
    void persistSettings({sourceLang});
  });

  els.targetLangSelect.addEventListener('change', () => {
    const targetLang = els.targetLangSelect.value as TargetLang;
    updateBrandSub(
      currentSettings.providerType,
      currentSettings.customBaseUrl,
      currentSettings.sourceLang,
      targetLang,
    );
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
        const active = document.activeElement;
        if (
          active !== els.apiKeyInput &&
          active !== els.modelCustomInput &&
          active !== els.customBaseUrlInput &&
          active !== els.customModelInput &&
          active !== els.customApiKeyInput &&
          active !== els.customTranslateBaseUrlInput &&
          active !== els.customTranslateModelInput &&
          active !== els.customTranslateApiKeyInput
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
