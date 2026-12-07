import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {GeminiProvider} from '../src/core/gemini-provider';
import {OpenAICompatibleProvider} from '../src/core/openai-compatible-provider';
import {OpenAIProvider} from '../src/core/openai-provider';
import {
  applyLiveProviderUpdate,
  createTranslatorProvider,
  getOptionalPermissionBaseUrl,
  validateProviderSettings,
} from '../src/core/provider-factory';
import {
  API_CONFIG,
  DEFAULT_SETTINGS,
  normalizeProviderType,
} from '../src/shared/constants';
import {
  hasOriginPermission,
  requestOriginPermission,
  validateEndpointBaseUrl,
} from '../src/shared/endpoint-url';
import {
  loadOpenAIUnsupportedResponseFormatModels,
  mergeSettings,
  recordOpenAIUnsupportedResponseFormatModel,
} from '../src/shared/storage';
import type {ExtensionSettings} from '../src/shared/types';

describe('endpoint URL validation & MV3 match patterns', () => {
  it('validates localhost and known remote hosts and strips ports from MV3 originPattern', () => {
    const local = validateEndpointBaseUrl('  http://localhost:11434/v1/  ');
    expect(local).toEqual({
      ok: true,
      normalizedUrl: 'http://localhost:11434/v1',
      originPattern: 'http://localhost/*',
      hostLabel: 'localhost:11434',
      isLocalhost: true,
    });

    const loopback = validateEndpointBaseUrl('http://127.0.0.1:8080/v1');
    expect(loopback).toEqual({
      ok: true,
      normalizedUrl: 'http://127.0.0.1:8080/v1',
      originPattern: 'http://127.0.0.1/*',
      hostLabel: '127.0.0.1:8080',
      isLocalhost: true,
    });

    const loopbackAlt = validateEndpointBaseUrl('http://127.0.0.2:8000/v1');
    expect(loopbackAlt.ok && loopbackAlt.isLocalhost).toBe(true);

    const anyAddr = validateEndpointBaseUrl('http://0.0.0.0:8080/v1');
    expect(anyAddr.ok && anyAddr.isLocalhost).toBe(true);

    const macMiniLan = validateEndpointBaseUrl('http://macmini.local:8080/v1/');
    expect(macMiniLan).toEqual({
      ok: true,
      normalizedUrl: 'http://macmini.local:8080/v1',
      originPattern: 'http://macmini.local/*',
      hostLabel: 'macmini.local:8080',
      isLocalhost: false,
    });

    const tailscale = validateEndpointBaseUrl(
      'https://macmini.tail1234.ts.net/api/v1',
    );
    expect(tailscale).toEqual({
      ok: true,
      normalizedUrl: 'https://macmini.tail1234.ts.net/api/v1',
      originPattern: 'https://macmini.tail1234.ts.net/*',
      hostLabel: 'macmini.tail1234.ts.net',
      isLocalhost: false,
    });
  });

  it('rejects invalid, non-HTTP(S), credentialed, or query-bearing base URLs', () => {
    const invalidCases = [
      '',
      '   ',
      'macmini.local:8080/v1',
      'ftp://macmini.local:8080/v1',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://user:pass@macmini.local:8080/v1',
      'http://macmini.local:8080/v1?key=123',
      'http://macmini.local:8080/v1#frag',
    ];

    for (const bad of invalidCases) {
      expect(validateEndpointBaseUrl(bad).ok).toBe(false);
    }
  });
});

describe('chrome.permissions origin helpers', () => {
  afterEach(() => {
    delete (globalThis as unknown as {chrome?: unknown}).chrome;
  });

  it('checks and requests single-origin port-free match pattern via chrome.permissions', async () => {
    const contains = vi.fn().mockResolvedValue(true);
    const request = vi.fn().mockResolvedValue(true);
    (globalThis as unknown as {chrome?: unknown}).chrome = {
      permissions: {contains, request},
    };

    const has = await hasOriginPermission('http://macmini.local:8080/v1');
    expect(has).toBe(true);
    expect(contains).toHaveBeenCalledWith({
      origins: ['http://macmini.local/*'],
    });

    const req = await requestOriginPermission('http://macmini.local:8080/v1');
    expect(req).toEqual({ok: true, originPattern: 'http://macmini.local/*'});
    expect(request).toHaveBeenCalledWith({
      origins: ['http://macmini.local/*'],
    });
  });

  it('returns clear error when user denies host permission', async () => {
    const request = vi.fn().mockResolvedValue(false);
    (globalThis as unknown as {chrome?: unknown}).chrome = {
      permissions: {request},
    };

    const res = await requestOriginPermission('http://192.168.1.42:8000/v1');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('http://192.168.1.42/*');
  });

  it('treats api.openai.com as an on-demand optional host permission instead of required manifest host_permissions', async () => {
    const contains = vi.fn().mockResolvedValue(false);
    const request = vi.fn().mockResolvedValue(true);
    (globalThis as unknown as {chrome?: unknown}).chrome = {
      permissions: {contains, request},
    };

    expect(getOptionalPermissionBaseUrl(DEFAULT_SETTINGS)).toBeNull();
    expect(
      getOptionalPermissionBaseUrl({
        ...DEFAULT_SETTINGS,
        providerType: 'openai',
      }),
    ).toBe(API_CONFIG.OPENAI_API_BASE);
    expect(
      getOptionalPermissionBaseUrl({
        ...DEFAULT_SETTINGS,
        providerType: 'openai-compatible',
        customBaseUrl: 'http://macmini.local:8080/v1',
      }),
    ).toBe('http://macmini.local:8080/v1');

    const has = await hasOriginPermission(API_CONFIG.OPENAI_API_BASE);
    expect(has).toBe(false);
    expect(contains).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });

    const req = await requestOriginPermission(API_CONFIG.OPENAI_API_BASE);
    expect(req).toEqual({
      ok: true,
      originPattern: 'https://api.openai.com/*',
    });
    expect(request).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });

    const manifest = JSON.parse(
      readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
    ) as {
      host_permissions?: string[];
      optional_host_permissions?: string[];
    };
    expect(manifest.host_permissions ?? []).not.toContain(
      'https://api.openai.com/*',
    );
    expect(manifest.optional_host_permissions ?? []).toContain('https://*/*');
  });
});

describe('provider settings normalization & factory', () => {
  it('normalizes providerType and sanitizes corrupted stored settings', () => {
    expect(normalizeProviderType('gemini')).toBe('gemini');
    expect(normalizeProviderType('openai')).toBe('openai');
    expect(normalizeProviderType('openai-compatible')).toBe(
      'openai-compatible',
    );
    expect(normalizeProviderType('unknown')).toBe('gemini');
    expect(normalizeProviderType(null)).toBe('gemini');

    const merged = mergeSettings(DEFAULT_SETTINGS, {
      providerType: 'bad-provider',
      apiKey: 'gem-key',
      openaiApiKey: 'sk-test',
      openaiModelId: '  gpt-audio  ',
    } as unknown as Partial<ExtensionSettings>);
    expect(merged.providerType).toBe('gemini');
    expect(merged.apiKey).toBe('gem-key');
    expect(merged.openaiApiKey).toBe('sk-test');
    expect(merged.openaiModelId).toBe('gpt-audio');
    expect(merged.customBaseUrl).toBe(DEFAULT_SETTINGS.customBaseUrl);
  });

  it('validates provider settings and creates the matching TranslatorProvider instance', () => {
    expect(validateProviderSettings(DEFAULT_SETTINGS).ok).toBe(false);

    const geminiSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'gemini',
      apiKey: 'AIza-test',
    };
    expect(validateProviderSettings(geminiSettings)).toEqual({ok: true});
    expect(createTranslatorProvider(geminiSettings)).toBeInstanceOf(
      GeminiProvider,
    );

    const openaiMissingKey: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'openai',
      openaiApiKey: '',
    };
    expect(validateProviderSettings(openaiMissingKey).ok).toBe(false);

    const openaiValid: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'openai',
      openaiApiKey: 'sk-test-key',
      openaiModelId: 'gpt-audio-mini',
    };
    expect(validateProviderSettings(openaiValid)).toEqual({ok: true});
    expect(createTranslatorProvider(openaiValid)).toBeInstanceOf(
      OpenAIProvider,
    );

    const customMissingModel: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'openai-compatible',
      customBaseUrl: 'http://macmini.local:8080/v1',
      customModelId: '',
    };
    expect(validateProviderSettings(customMissingModel).ok).toBe(false);

    const customValid: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'openai-compatible',
      customBaseUrl: 'http://macmini.local:8080/v1',
      customModelId: 'qwen2.5-omni-7b',
    };
    expect(validateProviderSettings(customValid)).toEqual({ok: true});
    expect(createTranslatorProvider(customValid)).toBeInstanceOf(
      OpenAICompatibleProvider,
    );
  });

  it('guards live provider switching and config updates during active capture', () => {
    const geminiSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      providerType: 'gemini',
      apiKey: 'AIza-test',
    };
    const initialProvider = createTranslatorProvider(geminiSettings);

    // Non-provider update should be a no-op
    const nonProviderRes = applyLiveProviderUpdate(
      initialProvider,
      'gemini',
      {...geminiSettings, vadThreshold: 0.02},
      {vadThreshold: 0.02},
    );
    expect(nonProviderRes.changed).toBe(false);
    expect(nonProviderRes.error).toBeUndefined();
    expect(nonProviderRes.provider).toBe(initialProvider);

    // Invalid live switch (missing customModelId) must preserve existing provider
    const invalidSwitchRes = applyLiveProviderUpdate(
      initialProvider,
      'gemini',
      {
        ...geminiSettings,
        providerType: 'openai-compatible',
        customBaseUrl: 'http://macmini.local:8080/v1',
        customModelId: '',
      },
      {providerType: 'openai-compatible'},
    );
    expect(invalidSwitchRes.changed).toBe(false);
    expect(invalidSwitchRes.error).toContain('Model ID');
    expect(invalidSwitchRes.provider).toBe(initialProvider);

    // Valid live switch creates the new provider instance
    const validSwitchRes = applyLiveProviderUpdate(
      initialProvider,
      'gemini',
      {
        ...geminiSettings,
        providerType: 'openai-compatible',
        customBaseUrl: 'http://macmini.local:8080/v1',
        customModelId: 'qwen2.5-omni-7b',
      },
      {
        providerType: 'openai-compatible',
        customBaseUrl: 'http://macmini.local:8080/v1',
        customModelId: 'qwen2.5-omni-7b',
      },
    );
    expect(validSwitchRes.changed).toBe(true);
    expect(validSwitchRes.error).toBeUndefined();
    expect(validSwitchRes.provider).toBeInstanceOf(OpenAICompatibleProvider);

    // Same-provider live config update mutates in place
    const inPlaceRes = applyLiveProviderUpdate(
      validSwitchRes.provider,
      'openai-compatible',
      {
        ...geminiSettings,
        providerType: 'openai-compatible',
        customBaseUrl: 'http://macmini.local:8080/v1',
        customModelId: 'gemma-3n',
      },
      {customModelId: 'gemma-3n'},
    );
    expect(inPlaceRes.changed).toBe(true);
    expect(inPlaceRes.provider).toBe(validSwitchRes.provider);

    // Switching to OpenAI without an API key must fail validation and keep previous provider
    const invalidOpenaiSwitch = applyLiveProviderUpdate(
      validSwitchRes.provider,
      'openai-compatible',
      {
        ...geminiSettings,
        providerType: 'openai',
        openaiApiKey: '',
      },
      {providerType: 'openai'},
    );
    expect(invalidOpenaiSwitch.changed).toBe(false);
    expect(invalidOpenaiSwitch.error).toContain('OpenAI API Key');
    expect(invalidOpenaiSwitch.provider).toBe(validSwitchRes.provider);

    // Valid live switch to OpenAI creates OpenAIProvider and supports in-place config update
    const validOpenaiSwitch = applyLiveProviderUpdate(
      validSwitchRes.provider,
      'openai-compatible',
      {
        ...geminiSettings,
        providerType: 'openai',
        openaiApiKey: 'sk-test',
        openaiModelId: 'gpt-audio-mini',
      },
      {
        providerType: 'openai',
        openaiApiKey: 'sk-test',
        openaiModelId: 'gpt-audio-mini',
      },
    );
    expect(validOpenaiSwitch.changed).toBe(true);
    expect(validOpenaiSwitch.provider).toBeInstanceOf(OpenAIProvider);

    const openaiInPlace = applyLiveProviderUpdate(
      validOpenaiSwitch.provider,
      'openai',
      {
        ...geminiSettings,
        providerType: 'openai',
        openaiApiKey: 'sk-test',
        openaiModelId: 'gpt-audio',
      },
      {openaiModelId: 'gpt-audio'},
    );
    expect(openaiInPlace.changed).toBe(true);
    expect(openaiInPlace.provider).toBe(validOpenaiSwitch.provider);
  });

  it('persists and deduplicates unsupported OpenAI response_format model IDs and seeds OpenAIProvider', async () => {
    const store: Record<string, unknown> = {};
    (globalThis as unknown as {chrome?: unknown}).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({[key]: store[key]})),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          }),
        },
      },
    };

    try {
      expect(await loadOpenAIUnsupportedResponseFormatModels()).toEqual([]);

      await recordOpenAIUnsupportedResponseFormatModel('  gpt-audio-custom  ');
      await recordOpenAIUnsupportedResponseFormatModel('gpt-audio-custom');
      await recordOpenAIUnsupportedResponseFormatModel('');
      await recordOpenAIUnsupportedResponseFormatModel('gpt-4o-audio-preview');

      const cached = await loadOpenAIUnsupportedResponseFormatModels();
      expect(cached).toEqual(['gpt-audio-custom', 'gpt-4o-audio-preview']);

      const provider = createTranslatorProvider(
        {
          ...DEFAULT_SETTINGS,
          providerType: 'openai',
          openaiApiKey: 'sk-test',
          openaiModelId: 'gpt-audio-custom',
        },
        {openaiUnsupportedResponseFormatModels: cached},
      );
      expect(provider).toBeInstanceOf(OpenAIProvider);
      expect(
        (provider as OpenAIProvider).isResponseFormatUnsupported(
          'gpt-audio-custom',
        ),
      ).toBe(true);
    } finally {
      delete (globalThis as unknown as {chrome?: unknown}).chrome;
    }
  });
});
