import {describe, expect, it, vi} from 'vitest';
import {OpenAICompatibleProvider} from '../src/core/openai-compatible-provider';
import {ProviderError} from '../src/core/translator-provider';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

describe('openai-compatible-provider', () => {
  it('sends audio chat completion without Authorization when apiKey is empty and reports $0 cost', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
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
        usage: {
          prompt_tokens: 320,
          completion_tokens: 24,
          prompt_tokens_details: {
            audio_tokens: 200,
          },
        },
      }),
    );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:11434/v1/',
      modelId: 'qwen2.5-omni-7b',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 4,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
      contextPrompt: 'Recent context:\n- [JA] テスト -> [ZH] 测试',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    const headers = init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBeUndefined();

    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe('qwen2.5-omni-7b');
    expect(body.response_format).toEqual({type: 'json_object'});
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('Return ONLY a valid JSON');
    expect(body.messages[1].content[0].text).toContain('Recent context:');
    expect(body.messages[1].content[1]).toEqual({
      type: 'input_audio',
      input_audio: {
        data: 'UklGRg==',
        format: 'wav',
      },
    });

    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('こんにちは');
    expect(result.translatedText).toBe('你好');
    expect(result.usage).toEqual({
      promptTokens: 320,
      candidatesTokens: 24,
      audioInputTokens: 200,
      textInputTokens: 120,
      estimatedCostUsd: 0,
    });
  });

  it('sends Bearer token to known remote host (e.g. home Mac mini) and extracts auto-detected lang from prose-wrapped JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            message: {
              content: [
                {
                  type: 'text',
                  text: 'Sure, here is the JSON:\n{"is_speech": true, "source_text": "Bonjour", "translated_text": "你好", "detected_lang": "FR"}',
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'gemma-3n-e4b',
      apiKey: 'my-home-token',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://macmini.local:8080/v1/chat/completions');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer my-home-token',
    );
    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('Bonjour');
    expect(result.translatedText).toBe('你好');
    expect(result.detectedLang).toBe('fr');
    expect(result.usage.estimatedCostUsd).toBe(0);
  });

  it('retries once without response_format on HTTP 400 and caches fallback for subsequent calls', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'response_format not supported'}}, 400),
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

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'local-audio-model',
      fetchFn: fetchMock,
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
  });

  it('does not retry or poison response_format cache on unrelated 400 errors or failed retries', async () => {
    const audioErrFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'input_audio is not supported'}}, 400),
      );

    const providerAudioErr = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8080/v1',
      modelId: 'text-only-model',
      fetchFn: audioErrFetch,
    });

    await expect(
      providerAudioErr.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({code: 'BAD_REQUEST', status: 400});
    expect(audioErrFetch).toHaveBeenCalledTimes(1);
    expect(providerAudioErr.isResponseFormatUnsupported()).toBe(false);

    const failedRetryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'response_format not supported'}}, 400),
      )
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'input_audio not supported'}}, 400),
      );

    const providerFailedRetry = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8080/v1',
      modelId: 'broken-model',
      fetchFn: failedRetryFetch,
    });

    await expect(
      providerFailedRetry.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({code: 'BAD_REQUEST', status: 400});
    expect(failedRetryFetch).toHaveBeenCalledTimes(2);
    expect(providerFailedRetry.isResponseFormatUnsupported()).toBe(false);
  });

  it('maps 401/403, 429, 404, 500, timeout, and parse errors cleanly', async () => {
    const provider401 = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'unauthorized'}, 401)),
    });
    await expect(
      provider401.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_ERROR',
      status: 401,
      retryable: false,
    });

    const provider429 = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'busy'}, 429)),
    });
    await expect(
      provider429.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      status: 429,
      retryable: true,
    });

    const provider404 = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'missing-model',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'model not found'}, 404)),
    });
    await expect(
      provider404.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 404,
      retryable: false,
    });

    const provider500 = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'internal'}, 503)),
    });
    await expect(
      provider500.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 503,
      retryable: true,
    });

    const providerTimeout = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      timeoutMs: 30,
      fetchFn: vi.fn<typeof fetch>().mockImplementation((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }),
    });
    await expect(
      providerTimeout.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });

    const providerBadJson = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse({
          choices: [{message: {content: 'not json at all'}}],
        }),
      ),
    });
    await expect(
      providerBadJson.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 1,
        sourceLang: 'auto',
        targetLang: 'en',
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('lists models from both OpenAI data[] and Ollama models[] responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: [
          {id: 'qwen2.5-omni-7b', owned_by: 'mlx'},
          {id: 'qwen2.5-omni-7b', owned_by: 'duplicate'},
        ],
        models: [{model: 'gemma-3n', name: 'Gemma 3n'}],
      }),
    );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'qwen2.5-omni-7b',
      fetchFn: fetchMock,
    });

    const models = await provider.listModels();
    expect(models).toEqual([
      {
        id: 'qwen2.5-omni-7b',
        displayName: 'qwen2.5-omni-7b',
        description: 'Owner: mlx',
      },
      {
        id: 'gemma-3n',
        displayName: 'Gemma 3n',
      },
    ]);
  });

  it('tests connection with audio probe and reports reachable, audio-unsupported, missing model, auth, 404, and unreachable errors', async () => {
    const okFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({data: [{id: 'qwen2.5-omni-7b'}]}))
      .mockResolvedValueOnce(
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
    const okProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'qwen2.5-omni-7b',
      fetchFn: okFetch,
    });
    expect(await okProvider.testConnection()).toEqual({ok: true});
    expect(okFetch).toHaveBeenCalledTimes(2);
    expect(okFetch.mock.calls[0][0]).toBe(
      'http://macmini.local:8080/v1/models',
    );
    expect(okFetch.mock.calls[1][0]).toBe(
      'http://macmini.local:8080/v1/chat/completions',
    );
    const probeBody = JSON.parse(String(okFetch.mock.calls[1][1]?.body));
    expect(probeBody.messages[1].content[1].type).toBe('input_audio');
    expect(probeBody.messages[1].content[1].input_audio.format).toBe('wav');

    const noModelFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({data: [{id: 'qwen2.5-omni-7b'}]}));
    const noModelProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: '',
      fetchFn: noModelFetch,
    });
    expect(await noModelProvider.testConnection()).toEqual({ok: true});
    expect(noModelFetch).toHaveBeenCalledTimes(1);

    const noAudioFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({data: [{id: 'llama3.2'}]}))
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'input_audio is not supported'}}, 400),
      );
    const noAudioProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8080/v1',
      modelId: 'llama3.2',
      fetchFn: noAudioFetch,
    });
    const noAudioRes = await noAudioProvider.testConnection();
    expect(noAudioRes.ok).toBe(false);
    expect(noAudioRes.error).toContain('rejected audio input');

    const missingModelProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'wrong-model',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({data: [{id: 'qwen2.5-omni-7b'}]})),
    });
    const missingRes = await missingModelProvider.testConnection();
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toContain('wrong-model');

    const authErrProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'forbidden'}, 403)),
    });
    const authRes = await authErrProvider.testConnection();
    expect(authRes.ok).toBe(false);
    expect(authRes.error).toContain('Authentication failed');

    const notFoundProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({error: 'not found'}, 404)),
    });
    const notFoundRes = await notFoundProvider.testConnection();
    expect(notFoundRes.ok).toBe(false);
    expect(notFoundRes.error).toContain('404');

    const unreachableProvider = new OpenAICompatibleProvider({
      baseUrl: 'http://macmini.local:8080/v1',
      modelId: 'm1',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new TypeError('Failed to fetch')),
    });
    const unreachableRes = await unreachableProvider.testConnection();
    expect(unreachableRes.ok).toBe(false);
    expect(unreachableRes.error).toContain('Cannot reach macmini.local:8080');
    expect(unreachableRes.error).not.toContain('CORS');
  });

  it('prefers /chat/completions even for Whisper-named models when server supports it', async () => {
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
      }),
    );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://100.69.180.62:8000/v1',
      modelId: 'mlx-community/whisper-large-v3-turbo',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://100.69.180.62:8000/v1/chat/completions',
    );
    expect(provider.getEndpointMode()).toBe('chat-completions');
    expect(result.sourceText).toBe('おはようございます');
    expect(result.translatedText).toBe('早上好');
  });

  it('falls back to Whisper /audio/transcriptions + /audio/translations when /chat/completions returns 404', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      .mockResolvedValueOnce(
        jsonResponse({
          task: 'transcribe',
          language: 'japanese',
          text: 'おはようございます',
          segments: [{text: 'おはようございます', no_speech_prob: 0.05}],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          text: 'Good morning',
        }),
      );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://100.69.180.62:8000/v1',
      modelId: 'mlx-community/whisper-large-v3-turbo',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'en',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://100.69.180.62:8000/v1/chat/completions',
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
      'http://100.69.180.62:8000/v1/audio/transcriptions',
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      'http://100.69.180.62:8000/v1/audio/translations',
    );

    const transcribeBody = fetchMock.mock.calls[1][1]?.body as FormData;
    expect(transcribeBody).toBeInstanceOf(FormData);
    expect(transcribeBody.get('model')).toBe(
      'mlx-community/whisper-large-v3-turbo',
    );
    expect(transcribeBody.get('response_format')).toBe('verbose_json');
    expect(transcribeBody.get('language')).toBeNull();
    expect(transcribeBody.get('file')).toBeInstanceOf(Blob);

    expect(provider.getEndpointMode()).toBe('whisper-audio');
    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('おはようございます');
    expect(result.translatedText).toBe('Good morning');
    expect(result.detectedLang).toBe('ja');
    expect(result.usage.estimatedCostUsd).toBe(0);
  });

  it('auto-falls back from /chat/completions 404 to Whisper /audio/transcriptions and supports testConnection probe', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{id: 'custom-asr-alias'}],
        }),
      )
      // /chat/completions returns FastAPI 404 Not Found
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      // Fallback /audio/transcriptions probe succeeds
      .mockResolvedValueOnce(
        jsonResponse({
          task: 'transcribe',
          language: 'en',
          text: '',
          segments: [{text: '', no_speech_prob: 0.95}],
        }),
      )
      // Subsequent live call uses cached whisper-audio directly (skips /chat/completions)
      .mockResolvedValueOnce(
        jsonResponse({
          task: 'transcribe',
          language: 'ja',
          text: 'こんにちは',
          segments: [{text: 'こんにちは', no_speech_prob: 0.02}],
        }),
      );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://100.69.180.62:8000/v1',
      modelId: 'custom-asr-alias',
      fetchFn: fetchMock,
    });

    const testRes = await provider.testConnection();
    expect(testRes).toEqual({ok: true});
    expect(provider.getEndpointMode()).toBe('whisper-audio');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const liveRes = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][0]).toBe(
      'http://100.69.180.62:8000/v1/audio/transcriptions',
    );
    const liveForm = fetchMock.mock.calls[3][1]?.body as FormData;
    expect(liveForm.get('language')).toBe('ja');
    expect(liveRes.isSpeech).toBe(true);
    expect(liveRes.sourceText).toBe('こんにちは');
    expect(liveRes.translatedText).toBe('');
    expect(liveRes.detectedLang).toBe('ja');
  });

  it('falls back to Whisper even when the host label contains the word "model"', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      .mockResolvedValueOnce(
        jsonResponse({text: 'こんにちは', language: 'ja'}),
      );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://model-box.local:8000/v1',
      modelId: 'whisper-1',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'http://model-box.local:8000/v1/audio/transcriptions',
    );
    expect(provider.getEndpointMode()).toBe('whisper-audio');
    expect(result.sourceText).toBe('こんにちは');
  });

  it('does not fall back to Whisper when /chat/completions reports a missing model', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {message: 'The model `foo` does not exist.'}},
          404,
        ),
      );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8000/v1',
      modelId: 'foo',
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'auto',
        targetLang: 'zh-CN',
      }),
    ).rejects.toThrow(/Model not found/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(provider.getEndpointMode()).toBeUndefined();
  });

  it('reports a combined error when neither /chat/completions nor /audio/transcriptions exists', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      .mockResolvedValueOnce(jsonResponse({detail: 'Method Not Allowed'}, 405));

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8000',
      modelId: 'whisper-1',
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'auto',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 405,
      message: expect.stringContaining(
        'Neither /chat/completions (HTTP 404) nor /audio/transcriptions (HTTP 405)',
      ),
    });
    expect(provider.getEndpointMode()).toBeUndefined();
  });

  it('reuses one decoded audio Blob across Whisper transcription and translation requests', async () => {
    const atobSpy = vi.spyOn(globalThis, 'atob');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      .mockResolvedValueOnce(jsonResponse({text: 'Bonjour', language: 'fr'}))
      .mockResolvedValueOnce(jsonResponse({text: 'Hello'}));

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://localhost:8000/v1',
      modelId: 'whisper-1',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'en',
    });

    expect(result.translatedText).toBe('Hello');
    expect(atobSpy).toHaveBeenCalledTimes(1);
    const file1 = (fetchMock.mock.calls[1][1]?.body as FormData).get('file');
    const file2 = (fetchMock.mock.calls[2][1]?.body as FormData).get('file');
    expect(file1).toBeInstanceOf(Blob);
    expect((file1 as Blob).size).toBe((file2 as Blob).size);
    atobSpy.mockRestore();
  });

  it('suppresses Whisper no-speech hallucinations and falls back from verbose_json to json', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({detail: 'Not Found'}, 404))
      .mockResolvedValueOnce(
        jsonResponse({detail: 'verbose_json response_format unsupported'}, 422),
      )
      .mockResolvedValueOnce(jsonResponse({text: 'Hello world'}))
      .mockResolvedValueOnce(
        jsonResponse({
          text: 'Thank you.',
          segments: [{text: 'Thank you.', no_speech_prob: 0.92}],
        }),
      );

    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://100.69.180.62:8000/v1',
      modelId: 'whisper-1',
      fetchFn: fetchMock,
    });

    const first = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });
    expect(first.isSpeech).toBe(true);
    expect(first.sourceText).toBe('Hello world');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      (fetchMock.mock.calls[2][1]?.body as FormData).get('response_format'),
    ).toBe('json');

    const second = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });
    expect(second.isSpeech).toBe(false);
    expect(second.sourceText).toBe('');
  });
});
