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

  return new GeminiProvider({
    apiKey: settings.apiKey,
    modelId: settings.modelId,
    timeoutMs,
    fetchFn,
  });
}
