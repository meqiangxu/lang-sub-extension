import {describe, expect, it, vi} from 'vitest';
import {OpenAIProvider} from '../src/core/openai-provider';
import {
  ProviderError,
  resolveChunkErrorAction,
} from '../src/core/translator-provider';
import {
  estimateOpenAICostUsd,
  getOpenAIPricingRates,
  isKnownOpenAIPricingModel,
} from '../src/shared/constants';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

describe('openai-provider', () => {
  it('sends chat completion with Bearer auth, modalities:["text"], input_audio, and parses JSON + usage cost', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                is_speech: true,
                source_text: 'おはようございます',
                translated_text: '早上好',
              }),
            },
          },
        ],
        usage: {
          prompt_tokens: 260,
          completion_tokens: 30,
          prompt_tokens_details: {
            audio_tokens: 160,
          },
        },
      }),
    );

    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-audio-mini',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 5,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
      contextPrompt: 'Recent context:\n- [JA] テスト -> [ZH] 测试',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(String(url)).not.toContain('key=');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-key');
    expect(headers['Content-Type']).toBe('application/json');

    const sentBody = JSON.parse(String(init?.body));
    expect(sentBody.model).toBe('gpt-audio-mini');
    expect(sentBody.modalities).toEqual(['text']);
    expect(sentBody.response_format).toEqual({type: 'json_object'});
    expect(sentBody.messages[0].role).toBe('system');
    expect(sentBody.messages[0].content).toContain('Return ONLY a valid JSON');
    expect(sentBody.messages[1].content[0].text).toContain('Recent context:');
    expect(sentBody.messages[1].content[1]).toEqual({
      type: 'input_audio',
      input_audio: {
        data: 'UklGRg==',
        format: 'wav',
      },
    });

    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('おはようございます');
    expect(result.translatedText).toBe('早上好');
    expect(result.usage.promptTokens).toBe(260);
    expect(result.usage.candidatesTokens).toBe(30);
    expect(result.usage.audioInputTokens).toBe(160);
    expect(result.usage.textInputTokens).toBe(100);
    expect(result.usage.estimatedCostUsd).toBeCloseTo(
      (160 / 1e6) * 10.0 + (100 / 1e6) * 0.6 + (30 / 1e6) * 2.4,
      10,
    );
  });

  it('uses model-specific OpenAI pricing rates for presets and dated snapshot IDs', () => {
    expect(getOpenAIPricingRates('gpt-audio-mini-2025-10-06')).toEqual({
      AUDIO_INPUT: 10.0,
      TEXT_INPUT: 0.6,
      TEXT_OUTPUT: 2.4,
    });
    expect(getOpenAIPricingRates('gpt-audio-2025-08-28')).toEqual({
      AUDIO_INPUT: 32.0,
      TEXT_INPUT: 2.5,
      TEXT_OUTPUT: 10.0,
    });
    expect(
      getOpenAIPricingRates('gpt-4o-mini-audio-preview-2024-12-17'),
    ).toEqual({
      AUDIO_INPUT: 10.0,
      TEXT_INPUT: 0.15,
      TEXT_OUTPUT: 0.6,
    });
    expect(getOpenAIPricingRates('gpt-4o-audio-preview-2025-06-03')).toEqual({
      AUDIO_INPUT: 40.0,
      TEXT_INPUT: 2.5,
      TEXT_OUTPUT: 10.0,
    });

    const flagshipCost = estimateOpenAICostUsd('gpt-audio', {
      audioInputTokens: 1000,
      textInputTokens: 500,
      candidatesTokens: 200,
    });
    expect(flagshipCost).toBeCloseTo(
      (1000 / 1e6) * 32.0 + (500 / 1e6) * 2.5 + (200 / 1e6) * 10.0,
      10,
    );

    expect(isKnownOpenAIPricingModel('gpt-audio-mini')).toBe(true);
    expect(isKnownOpenAIPricingModel('gpt-4o-audio-preview-2025-06-03')).toBe(
      true,
    );
    expect(isKnownOpenAIPricingModel('gpt-5-audio-custom')).toBe(false);
    // Unknown custom models fall back conservatively to full `gpt-audio` rates
    expect(getOpenAIPricingRates('gpt-5-audio-custom')).toEqual({
      AUDIO_INPUT: 32.0,
      TEXT_INPUT: 2.5,
      TEXT_OUTPUT: 10.0,
    });
  });

  it('falls back to audioDurationSec * 10 tokens when usage is absent', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                is_speech: false,
                source_text: '',
                translated_text: '',
              }),
            },
          },
        ],
      }),
    );

    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-audio-mini',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 4,
      sourceLang: 'ja',
      targetLang: 'en',
    });

    expect(result.isSpeech).toBe(false);
    expect(result.usage.promptTokens).toBe(40);
    expect(result.usage.audioInputTokens).toBe(40);
    expect(result.usage.textInputTokens).toBe(0);
    expect(result.usage.candidatesTokens).toBe(0);
    expect(result.usage.estimatedCostUsd).toBeCloseTo((40 / 1e6) * 10.0, 10);
  });

  it('parses auto-detect detected_lang from content part arrays', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            message: {
              content: [
                {
                  type: 'text',
                  text: '```json\n{"is_speech": true, "source_text": "Bonjour tout le monde", "translated_text": "大家好", "detected_lang": "FR"}\n```',
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-audio',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });

    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('Bonjour tout le monde');
    expect(result.translatedText).toBe('大家好');
    expect(result.detectedLang).toBe('fr');
  });

  it('retries once without response_format on HTTP 400 and caches fallback per model', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              message:
                'response_format json_object is not supported for this audio model',
            },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  is_speech: true,
                  source_text: 'ありがとう',
                  translated_text: '谢谢',
                }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  is_speech: true,
                  source_text: 'またね',
                  translated_text: '再见',
                }),
              },
            },
          ],
        }),
      );

    const onUnsupported = vi.fn();
    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-4o-audio-preview',
      fetchFn: fetchMock,
      onResponseFormatUnsupported: onUnsupported,
    });

    expect(provider.isResponseFormatUnsupported()).toBe(false);

    const first = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });
    expect(first.translatedText).toBe('谢谢');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(provider.isResponseFormatUnsupported()).toBe(true);
    expect(onUnsupported).toHaveBeenCalledTimes(1);
    expect(onUnsupported).toHaveBeenCalledWith('gpt-4o-audio-preview');

    const body1 = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const body2 = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(body1.response_format).toEqual({type: 'json_object'});
    expect(body2.response_format).toBeUndefined();

    const second = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });
    expect(second.translatedText).toBe('再见');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const body3 = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(body3.response_format).toBeUndefined();

    // A new provider instance seeded with persisted unsupported models skips response_format on request #1
    const seededFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                is_speech: true,
                source_text: 'こんにちは',
                translated_text: '你好',
              }),
            },
          },
        ],
      }),
    );
    const seededProvider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-4o-audio-preview',
      fetchFn: seededFetch,
      unsupportedResponseFormatModels: ['gpt-4o-audio-preview'],
    });
    expect(seededProvider.isResponseFormatUnsupported()).toBe(true);
    const seededRes = await seededProvider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 1,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });
    expect(seededRes.translatedText).toBe('你好');
    expect(seededFetch).toHaveBeenCalledTimes(1);
    const seededBody = JSON.parse(String(seededFetch.mock.calls[0][1]?.body));
    expect(seededBody.response_format).toBeUndefined();
  });

  it('does not retry or poison response_format cache on unrelated HTTP 400 errors', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {message: 'This model does not support audio input'}},
          400,
        ),
      );

    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-4o-mini',
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({code: 'BAD_REQUEST', status: 400});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(provider.isResponseFormatUnsupported()).toBe(false);
  });

  it('maps auth, quota/rate-limit, 404, 5xx, timeout, and parse errors properly', async () => {
    const emptyKeyProvider = new OpenAIProvider({
      apiKey: '   ',
      modelId: 'gpt-audio-mini',
    });
    await expect(
      emptyKeyProvider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_ERROR',
      status: 401,
      retryable: false,
    });

    const fetch401 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'Incorrect API key'}}, 401),
      );
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-bad',
        modelId: 'gpt-audio-mini',
        fetchFn: fetch401,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_ERROR',
      status: 401,
      retryable: false,
    });

    const fetch429Quota = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {code: 'insufficient_quota', message: 'Quota exceeded'}},
          429,
        ),
      );
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        fetchFn: fetch429Quota,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      retryable: false,
      message: 'OpenAI API quota exceeded (429). Check your billing plan.',
    });

    const fetch429RateLimit = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {code: 'rate_limit_exceeded', message: 'Too many requests'}},
          429,
        ),
      );
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        fetchFn: fetch429RateLimit,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      status: 429,
      retryable: true,
      message: 'Rate limited by OpenAI API',
    });

    const fetch404 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'Model does not exist'}}, 404),
      );
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-missing',
        fetchFn: fetch404,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 404,
      retryable: false,
    });

    const fetch502 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Bad Gateway', {status: 502}));
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        fetchFn: fetch502,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 502,
      retryable: true,
    });

    const fetchTimeout = vi
      .fn<typeof fetch>()
      .mockImplementation((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        });
      });
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        timeoutMs: 35,
        fetchFn: fetchTimeout,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });

    const fetchBadJson = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [{message: {content: '{malformed'}}],
      }),
    );
    await expect(
      new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        fetchFn: fetchBadJson,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('lists only audio-capable Chat Completions models and verifies connection', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {id: 'gpt-4o-mini', owned_by: 'system'},
            {id: 'gpt-audio-mini', owned_by: 'system'},
            {id: 'gpt-audio', owned_by: 'system'},
            {id: 'gpt-4o-mini-audio-preview', owned_by: 'system'},
            {id: 'gpt-4o-realtime-preview', owned_by: 'system'},
            {id: 'gpt-realtime-audio', owned_by: 'system'},
            {id: 'gpt-4o-mini-transcribe', owned_by: 'system'},
            {id: 'gpt-4o-mini-tts', owned_by: 'system'},
            {id: 'whisper-1', owned_by: 'openai-internal'},
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({id: 'gpt-audio-mini'}, 200))
      .mockResolvedValueOnce(jsonResponse({id: 'gpt-4o'}, 200))
      .mockResolvedValueOnce(jsonResponse({error: {message: 'Not found'}}, 404))
      .mockResolvedValueOnce(jsonResponse({error: {message: 'Denied'}}, 401))
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'Endpoint not found'}}, 404),
      );

    const provider = new OpenAIProvider({
      apiKey: 'sk-test-key',
      modelId: 'gpt-audio-mini',
      fetchFn: fetchMock,
    });

    const models = await provider.listModels();
    expect(models.map(m => m.id)).toEqual([
      'gpt-4o-mini-audio-preview',
      'gpt-audio',
      'gpt-audio-mini',
    ]);

    expect(await provider.testConnection()).toEqual({ok: true});

    provider.updateConfig({modelId: 'gpt-4o'});
    const nonAudioCheck = await provider.testConnection();
    expect(nonAudioCheck.ok).toBe(true);
    expect(nonAudioCheck.warning).toContain('gpt-4o');
    expect(nonAudioCheck.warning).toContain('audio');

    provider.updateConfig({modelId: 'gpt-audio-unknown'});
    const notFound = await provider.testConnection();
    expect(notFound.ok).toBe(false);
    expect(notFound.error).toContain('gpt-audio-unknown');

    provider.updateConfig({apiKey: 'sk-invalid'});
    const unauthorized = await provider.testConnection();
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.error).toContain('Invalid OpenAI API Key');

    // A 404 from GET /models must report endpoint not found rather than blaming the configured modelId
    await expect(provider.listModels()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 404,
      message: 'OpenAI API endpoint not found (404).',
    });
  });

  it('stops capture cleanly on OpenAI insufficient_quota while backing off on transient rate limits', async () => {
    const fetchQuota = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {code: 'insufficient_quota', message: 'Quota exceeded'}},
          429,
        ),
      );

    let caughtErr: unknown;
    try {
      await new OpenAIProvider({
        apiKey: 'sk-test',
        modelId: 'gpt-audio-mini',
        fetchFn: fetchQuota,
      }).translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      });
    } catch (err) {
      caughtErr = err;
    }

    expect(caughtErr).toBeInstanceOf(ProviderError);
    expect(resolveChunkErrorAction(caughtErr as ProviderError, 0, 3)).toEqual({
      type: 'stop',
      errorMessage: 'OpenAI API quota exceeded (429). Check your billing plan.',
    });

    expect(
      resolveChunkErrorAction(
        new ProviderError(
          'RATE_LIMIT',
          'Rate limited by OpenAI API',
          429,
          true,
        ),
        0,
        3,
      ),
    ).toEqual({
      type: 'backoff',
      statusBadge: 'Rate limited, retrying...',
    });

    expect(
      resolveChunkErrorAction(
        new ProviderError(
          'AUTH_ERROR',
          'Invalid OpenAI API Key or Permission Denied',
          401,
          false,
        ),
        0,
        3,
      ),
    ).toEqual({
      type: 'stop',
      errorMessage: 'Invalid OpenAI API Key or Permission Denied',
    });

    expect(
      resolveChunkErrorAction(
        new ProviderError('BAD_REQUEST', 'Bad audio format', 400, false),
        1,
        3,
      ),
    ).toEqual({
      type: 'skip',
      statusBadge: 'Bad audio format',
      consecutiveBadRequests: 2,
    });

    expect(
      resolveChunkErrorAction(
        new ProviderError('BAD_REQUEST', 'Bad audio format', 400, false),
        2,
        3,
      ),
    ).toEqual({
      type: 'stop',
      errorMessage: 'Bad audio format',
    });
  });
});
