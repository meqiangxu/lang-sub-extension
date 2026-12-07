import {API_CONFIG, normalizeProviderType} from '../shared/constants';
import {validateEndpointBaseUrl} from '../shared/endpoint-url';
import type {ExtensionSettings} from '../shared/types';
import {GeminiProvider} from './gemini-provider';
import {OpenAICompatibleProvider} from './openai-compatible-provider';
import {OpenAIProvider} from './openai-provider';
import type {TranslatorProvider} from './translator-provider';

export interface ProviderFactoryOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  openaiUnsupportedResponseFormatModels?: Iterable<string>;
  onOpenAIResponseFormatUnsupported?: (modelId: string) => void;
}

/**
 * Returns the base URL requiring Chrome optional host permission for the active provider,
 * or null when covered by required manifest host_permissions (Gemini).
 */
export function getOptionalPermissionBaseUrl(
  settings: Pick<ExtensionSettings, 'providerType' | 'customBaseUrl'>,
): string | null {
  const providerType = normalizeProviderType(settings.providerType);
  if (providerType === 'openai-compatible') {
    return settings.customBaseUrl;
  }
  if (providerType === 'openai') {
    return API_CONFIG.OPENAI_API_BASE;
  }
  return null;
}

export function validateProviderSettings(
  settings: ExtensionSettings,
): {ok: true} | {ok: false; error: string} {
  const providerType = normalizeProviderType(settings.providerType);
  if (providerType === 'openai-compatible') {
    const urlCheck = validateEndpointBaseUrl(settings.customBaseUrl);
    if (!urlCheck.ok) {
      return {ok: false, error: urlCheck.error};
    }
    if (!settings.customModelId.trim()) {
      return {
        ok: false,
        error:
          'Please enter or select a Model ID for your local / known-host endpoint.',
      };
    }
    return {ok: true};
  }

  if (providerType === 'openai') {
    if (!settings.openaiApiKey.trim()) {
      return {
        ok: false,
        error: 'Please enter your OpenAI API Key before starting.',
      };
    }
    if (!settings.openaiModelId.trim()) {
      return {
        ok: false,
        error: 'Please enter or select an OpenAI Model ID.',
      };
    }
    return {ok: true};
  }

  if (!settings.apiKey.trim()) {
    return {
      ok: false,
      error: 'Please enter your Gemini API Key before starting.',
    };
  }
  return {ok: true};
}

export function createTranslatorProvider(
  settings: ExtensionSettings,
  options?: ProviderFactoryOptions,
): TranslatorProvider {
  const providerType = normalizeProviderType(settings.providerType);
  const timeoutMs = options?.timeoutMs ?? API_CONFIG.REQUEST_TIMEOUT_MS;
  const fetchFn = options?.fetchFn;

  if (providerType === 'openai-compatible') {
    return new OpenAICompatibleProvider({
      baseUrl: settings.customBaseUrl,
      modelId: settings.customModelId,
      apiKey: settings.customApiKey,
      timeoutMs,
      fetchFn,
    });
  }

  if (providerType === 'openai') {
    return new OpenAIProvider({
      apiKey: settings.openaiApiKey,
      modelId: settings.openaiModelId,
      timeoutMs,
      fetchFn,
      unsupportedResponseFormatModels:
        options?.openaiUnsupportedResponseFormatModels,
      onResponseFormatUnsupported: options?.onOpenAIResponseFormatUnsupported,
    });
  }

  return new GeminiProvider({
    apiKey: settings.apiKey,
    modelId: settings.modelId,
    timeoutMs,
    fetchFn,
  });
}

const PROVIDER_SETTING_KEYS: ReadonlyArray<keyof ExtensionSettings> = [
  'providerType',
  'apiKey',
  'modelId',
  'openaiApiKey',
  'openaiModelId',
  'customBaseUrl',
  'customApiKey',
  'customModelId',
];

export function hasProviderSettingChanges(
  partial: Partial<ExtensionSettings>,
): boolean {
  return PROVIDER_SETTING_KEYS.some(key => partial[key] !== undefined);
}

export function omitProviderSettings(
  partial: Partial<ExtensionSettings>,
): Partial<ExtensionSettings> {
  const filtered: Partial<ExtensionSettings> = {...partial};
  for (const key of PROVIDER_SETTING_KEYS) {
    delete filtered[key];
  }
  return filtered;
}

export interface LiveProviderUpdateResult {
  provider: TranslatorProvider;
  changed: boolean;
  error?: string;
}

/**
 * Safely applies a live settings update to an active TranslatorProvider during capture.
 * Refuses to swap or mutate the provider if the resulting settings fail validation.
 */
export function applyLiveProviderUpdate(
  currentProvider: TranslatorProvider,
  prevProviderType: ExtensionSettings['providerType'],
  nextSettings: ExtensionSettings,
  partial: Partial<ExtensionSettings>,
  options?: ProviderFactoryOptions,
): LiveProviderUpdateResult {
  if (!hasProviderSettingChanges(partial)) {
    return {provider: currentProvider, changed: false};
  }

  const validation = validateProviderSettings(nextSettings);
  if (!validation.ok) {
    return {
      provider: currentProvider,
      changed: false,
      error: validation.error,
    };
  }

  const nextProviderType = normalizeProviderType(nextSettings.providerType);
  if (nextProviderType !== normalizeProviderType(prevProviderType)) {
    return {
      provider: createTranslatorProvider(nextSettings, options),
      changed: true,
    };
  }

  if (
    currentProvider instanceof GeminiProvider &&
    (partial.apiKey !== undefined || partial.modelId !== undefined)
  ) {
    currentProvider.updateConfig({
      apiKey: partial.apiKey,
      modelId: partial.modelId,
    });
    return {provider: currentProvider, changed: true};
  }

  if (
    currentProvider instanceof OpenAIProvider &&
    (partial.openaiApiKey !== undefined || partial.openaiModelId !== undefined)
  ) {
    currentProvider.updateConfig({
      apiKey: partial.openaiApiKey,
      modelId: partial.openaiModelId,
    });
    return {provider: currentProvider, changed: true};
  }

  if (
    currentProvider instanceof OpenAICompatibleProvider &&
    (partial.customBaseUrl !== undefined ||
      partial.customApiKey !== undefined ||
      partial.customModelId !== undefined)
  ) {
    currentProvider.updateConfig({
      baseUrl: partial.customBaseUrl,
      apiKey: partial.customApiKey,
      modelId: partial.customModelId,
    });
    return {provider: currentProvider, changed: true};
  }

  return {provider: currentProvider, changed: false};
}
