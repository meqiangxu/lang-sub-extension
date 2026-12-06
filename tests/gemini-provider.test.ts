import {describe, expect, it, vi} from 'vitest';
import {GeminiProvider, ProviderError} from '../src/core/gemini-provider';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

describe('gemini-provider', () => {
  it('sends structured request with x-goog-api-key header and parses valid JSON + usageMetadata', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    is_speech: true,
                    source_text: 'おはようございます',
                    translated_text: '早上好',
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 260,
          candidatesTokenCount: 30,
          promptTokensDetails: [
            {modality: 'AUDIO', tokenCount: 160},
            {modality: 'TEXT', tokenCount: 100},
          ],
        },
      }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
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
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent',
    );
    expect(String(url)).not.toContain('key=');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'test-api-key',
    );

    const sentBody = JSON.parse(String(init?.body));
    expect(sentBody.generationConfig.responseMimeType).toBe('application/json');
    expect(sentBody.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 0,
    });
    expect(sentBody.contents[0].parts[0].text).toContain('Recent context:');
    expect(sentBody.contents[0].parts[1].inlineData).toEqual({
      mimeType: 'audio/wav',
      data: 'UklGRg==',
    });

    expect(result.isSpeech).toBe(true);
    expect(result.sourceText).toBe('おはようございます');
    expect(result.translatedText).toBe('早上好');
    expect(result.usage.promptTokens).toBe(260);
    expect(result.usage.candidatesTokens).toBe(30);
    expect(result.usage.audioInputTokens).toBe(160);
    expect(result.usage.textInputTokens).toBe(100);
    expect(result.usage.estimatedCostUsd).toBeCloseTo(
      (160 / 1e6) * 3.0 + (100 / 1e6) * 0.75 + (30 / 1e6) * 4.5,
      10,
    );
  });

  it('falls back to audioDurationSec * 32 tokens when usageMetadata is absent', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    is_speech: false,
                    source_text: '',
                    translated_text: '',
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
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
    expect(result.usage.promptTokens).toBe(128);
    expect(result.usage.audioInputTokens).toBe(128);
    expect(result.usage.candidatesTokens).toBe(0);
    expect(result.usage.estimatedCostUsd).toBeCloseTo((128 / 1e6) * 3.0, 10);
  });

  it('retries once without thinkingConfig on HTTP 400 and caches compatibility flag for the session', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1st call fails with 400 because model rejects thinkingConfig
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 400,
              message: 'Unknown name "thinkingConfig" in generationConfig',
            },
          },
          400,
        ),
      )
      // Retry without thinkingConfig succeeds
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      is_speech: true,
                      source_text: 'ありがとう',
                      translated_text: '谢谢',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      )
      // Subsequent call on same model skips thinkingConfig immediately
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      is_speech: true,
                      source_text: 'またね',
                      translated_text: '再见',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-2.0-flash',
      fetchFn: fetchMock,
    });

    expect(provider.isThinkingUnsupported()).toBe(false);

    const first = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });

    expect(first.translatedText).toBe('谢谢');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(provider.isThinkingUnsupported()).toBe(true);

    const bodyAttempt1 = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const bodyAttempt2 = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(bodyAttempt1.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 0,
    });
    expect(bodyAttempt2.generationConfig.thinkingConfig).toBeUndefined();

    // 2nd request should only fire 1 fetch without thinkingConfig
    const second = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'ja',
      targetLang: 'zh-CN',
    });
    expect(second.translatedText).toBe('再见');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const bodyCall3 = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(bodyCall3.generationConfig.thinkingConfig).toBeUndefined();
  });

  it('maps 401/403 and 400 API_KEY_INVALID to non-retryable AUTH_ERROR', async () => {
    const fetch401 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'Unauthorized'}}, 401),
      );

    const provider = new GeminiProvider({
      apiKey: 'bad-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetch401,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      code: 'AUTH_ERROR',
      status: 401,
      retryable: false,
    });

    const fetchInvalid400 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {error: {status: 'INVALID_ARGUMENT', message: 'API_KEY_INVALID'}},
          400,
        ),
      );
    const provider2 = new GeminiProvider({
      apiKey: 'bad-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchInvalid400,
    });

    await expect(
      provider2.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_ERROR',
      retryable: false,
    });
    // Should NOT retry thinkingConfig on invalid API key
    expect(fetchInvalid400).toHaveBeenCalledTimes(1);
  });

  it('maps 429 to retryable RATE_LIMIT error', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({error: {message: 'Resource exhausted'}}, 429),
      );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      status: 429,
      retryable: true,
    });
  });

  it('aborts and throws TIMEOUT error when request exceeds timeoutMs', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        });
      });
    });

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      timeoutMs: 40,
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });
  });

  it('throws PARSE_ERROR on malformed subtitle JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        candidates: [{content: {parts: [{text: '{not valid json'}]}}],
      }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchMock,
    });

    await expect(
      provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'ja',
        targetLang: 'zh-CN',
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('lists generateContent-capable Gemini models and tests connection', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          models: [
            {
              name: 'models/gemini-3-flash-preview',
              displayName: 'Gemini 3 Flash Preview',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/embedding-001',
              displayName: 'Embedding',
              supportedGenerationMethods: ['embedContent'],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({name: 'models/gemini-3-flash-preview'}, 200),
      );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchMock,
    });

    const models = await provider.listModels();
    expect(models).toEqual([
      {
        id: 'gemini-3-flash-preview',
        displayName: 'Gemini 3 Flash Preview',
        description: undefined,
      },
    ]);

    const testRes = await provider.testConnection();
    expect(testRes).toEqual({ok: true});
  });

  it('builds language-specific prompts for ko, es, fr, and de source languages', async () => {
    const cases = [
      {
        sourceLang: 'ko' as const,
        targetLang: 'zh-CN' as const,
        expectedSource: 'Korean',
        expectedTarget: 'Simplified Chinese',
      },
      {
        sourceLang: 'es' as const,
        targetLang: 'en' as const,
        expectedSource: 'Spanish',
        expectedTarget: 'English',
      },
      {
        sourceLang: 'fr' as const,
        targetLang: 'zh-CN' as const,
        expectedSource: 'French',
        expectedTarget: 'Simplified Chinese',
      },
      {
        sourceLang: 'de' as const,
        targetLang: 'en' as const,
        expectedSource: 'German',
        expectedTarget: 'English',
      },
    ];

    for (const c of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      is_speech: true,
                      source_text: 'sample',
                      translated_text: 'translated',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      );

      const provider = new GeminiProvider({
        apiKey: 'test-api-key',
        modelId: 'gemini-3-flash-preview',
        fetchFn: fetchMock,
      });

      await provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: c.sourceLang,
        targetLang: c.targetLang,
      });

      const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      const sysText: string = sentBody.systemInstruction.parts[0].text;
      const userText: string = sentBody.contents[0].parts[0].text;

      expect(sysText).toContain(`${c.expectedSource} online videos`);
      expect(sysText).toContain(`spoken ${c.expectedSource} audio`);
      expect(sysText).toContain(c.expectedTarget);
      expect(userText).toContain(
        `attached ${c.expectedSource} audio clip into ${c.expectedTarget}`,
      );
      expect(
        sentBody.generationConfig.responseSchema.properties.detected_lang,
      ).toBeUndefined();
    }
  });

  it('builds auto-detect prompts with detected_lang schema when sourceLang is auto', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    is_speech: true,
                    source_text: 'Bonjour tout le monde',
                    translated_text: '大家好',
                    detected_lang: 'FR',
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'auto',
      targetLang: 'zh-CN',
    });

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const sysText: string = sentBody.systemInstruction.parts[0].text;
    const userText: string = sentBody.contents[0].parts[0].text;

    expect(sysText).toContain('Automatically detect the spoken language');
    expect(sysText).toContain('detected_lang');
    expect(sysText).toContain('Simplified Chinese');
    expect(sysText).not.toContain('Japanese');
    expect(
      sentBody.generationConfig.responseSchema.properties.detected_lang,
    ).toEqual({type: 'STRING'});
    expect(sentBody.generationConfig.responseSchema.required).toContain(
      'detected_lang',
    );
    expect(userText).toContain(
      'detect the spoken language, transcribe it, and translate the attached audio clip into Simplified Chinese',
    );
    expect(result.sourceText).toBe('Bonjour tout le monde');
    expect(result.translatedText).toBe('大家好');
    expect(result.detectedLang).toBe('fr');
  });

  it('falls back to auto-detect prompts instead of throwing for an unsupported sourceLang', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    is_speech: true,
                    source_text: 'Olá',
                    translated_text: 'Hello',
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-api-key',
      modelId: 'gemini-3-flash-preview',
      fetchFn: fetchMock,
    });

    const result = await provider.translateAudio({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      audioDurationSec: 2,
      sourceLang: 'pt' as unknown as 'auto',
      targetLang: 'en',
    });

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(sentBody.systemInstruction.parts[0].text).toContain(
      'Automatically detect the spoken language',
    );
    expect(result.translatedText).toBe('Hello');
  });

  it('ignores detected_lang when is_speech is false or code format is invalid', async () => {
    const badCases = [
      {
        is_speech: false,
        source_text: '',
        translated_text: '',
        detected_lang: 'ja',
      },
      {
        is_speech: true,
        source_text: 'こんにちは',
        translated_text: '你好',
        detected_lang: 'Japanese',
      },
      {
        is_speech: true,
        source_text: 'こんにちは',
        translated_text: '你好',
        detected_lang: '',
      },
      {
        is_speech: true,
        source_text: 'こんにちは',
        translated_text: '你好',
        detected_lang: '123',
      },
    ];

    for (const payload of badCases) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse({
          candidates: [
            {
              content: {
                parts: [{text: JSON.stringify(payload)}],
              },
            },
          ],
        }),
      );

      const provider = new GeminiProvider({
        apiKey: 'test-api-key',
        modelId: 'gemini-3-flash-preview',
        fetchFn: fetchMock,
      });

      const result = await provider.translateAudio({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        audioDurationSec: 2,
        sourceLang: 'auto',
        targetLang: 'zh-CN',
      });

      expect(result.detectedLang).toBeUndefined();
    }
  });
});
