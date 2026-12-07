import {API_CONFIG, normalizeProviderType} from '../shared/constants';
import {validateEndpointBaseUrl} from '../shared/endpoint-url';
import type {ExtensionSettings} from '../shared/types';
import {GeminiProvider} from './gemini-provider';
import {OpenAICompatibleProvider} from './openai-compatible-provider';
import type {TranslatorProvider} from './translator-provider';

export interface ProviderFactoryOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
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

    const hasTranslateUrl = settings.customTranslateBaseUrl.trim().length > 0;
    const hasTranslateModel = settings.customTranslateModelId.trim().length > 0;
    if (hasTranslateUrl || hasTranslateModel) {
      const translateUrlCheck = validateEndpointBaseUrl(
        settings.customTranslateBaseUrl,
      );
      if (!translateUrlCheck.ok) {
        return {
          ok: false,
          error: `Translation LLM URL: ${translateUrlCheck.error}`,
        };
      }
      if (!hasTranslateModel) {
        return {
          ok: false,
          error:
            'Please enter or select a Model ID for the Translation LLM (or clear the Translation Base URL to disable it).',
        };
      }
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
      translateBaseUrl: settings.customTranslateBaseUrl,
      translateModelId: settings.customTranslateModelId,
      translateApiKey: settings.customTranslateApiKey,
      timeoutMs,
      fetchFn,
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
  'customBaseUrl',
  'customApiKey',
  'customModelId',
  'customTranslateBaseUrl',
  'customTranslateApiKey',
  'customTranslateModelId',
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
    currentProvider instanceof OpenAICompatibleProvider &&
    (partial.customBaseUrl !== undefined ||
      partial.customApiKey !== undefined ||
      partial.customModelId !== undefined ||
      partial.customTranslateBaseUrl !== undefined ||
      partial.customTranslateApiKey !== undefined ||
      partial.customTranslateModelId !== undefined)
  ) {
    currentProvider.updateConfig({
      baseUrl: partial.customBaseUrl,
      apiKey: partial.customApiKey,
      modelId: partial.customModelId,
      translateBaseUrl: partial.customTranslateBaseUrl,
      translateApiKey: partial.customTranslateApiKey,
      translateModelId: partial.customTranslateModelId,
    });
    return {provider: currentProvider, changed: true};
  }

  return {provider: currentProvider, changed: false};
}
