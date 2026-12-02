import { describe, expect, it } from 'vitest';
import { ProviderError, type ModelRequest } from '@/runtime/provider';
import { CLIENT_HEADER, createGeminiProvider, fromGeminiResponse, toGeminiRequest } from './gemini';

/*
 * The Gemini adapter (Phase 2.1). Pure translation and validation, plus the
 * transport to the LOCAL provider service (faked here). No Google endpoint and no
 * key is ever involved in the browser-side adapter.
 */

const request: ModelRequest = {
  config: { model: 'some-model', maxOutputTokens: 1024 },
  system: 'Rules.',
  tools: [
    {
      name: 'read_task',
      description: 'One task.',
      parameters: {
        type: 'object',
        properties: { task_id: { type: 'string', description: 'ID' } },
        required: ['task_id'],
      },
    },
  ],
  messages: [
    { role: 'user', content: 'Do it.' },
    {
      role: 'assistant',
      content: '',
      calls: [{ id: 'call-1', name: 'read_task', args: { task_id: 'task_1' } }],
      raw: [
        {
          functionCall: { id: 'call-1', name: 'read_task', args: { task_id: 'task_1' } },
          thoughtSignature: 'sig',
        },
      ],
    },
    {
      role: 'tool',
      results: [
        { callId: 'call-1', name: 'read_task', content: { untrusted_data: { title: 'X' } } },
      ],
    },
  ],
};

describe('request translation', () => {
  it('maps system, tools, turns and tool results; echoes the model’s parts verbatim', () => {
    const body = toGeminiRequest(request);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Rules.' }] });
    expect(body.generationConfig).toEqual({ maxOutputTokens: 1024 });
    expect(body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'read_task',
            description: 'One task.',
            parameters: {
              type: 'OBJECT',
              properties: { task_id: { type: 'STRING', description: 'ID' } },
              required: ['task_id'],
            },
          },
        ],
      },
    ]);
    const contents = body.contents as { role: string; parts: unknown[] }[];
    expect(contents.map((content) => content.role)).toEqual(['user', 'model', 'user']);
    // The signature the API requires is returned unchanged.
    expect(contents[1]?.parts[0]).toMatchObject({ thoughtSignature: 'sig' });
    expect(contents[2]?.parts[0]).toEqual({
      functionResponse: {
        name: 'read_task',
        id: 'call-1',
        response: { result: { untrusted_data: { title: 'X' } } },
      },
    });
  });

  it('never contains a credential', () => {
    expect(JSON.stringify(toGeminiRequest(request))).not.toMatch(/key/i);
  });
});

describe('response validation', () => {
  it('returns text and calls, hides thoughts, and reports usage', () => {
    const response = fromGeminiResponse({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { text: 'private reasoning', thought: true },
              { text: 'Looking.' },
              { functionCall: { name: 'read_task', args: { task_id: 'task_1' } } },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10 },
    });
    expect(response.text).toBe('Looking.');
    expect(response.calls).toEqual([
      { id: 'local:2', name: 'read_task', args: { task_id: 'task_1' } },
    ]);
    expect(response.usage).toEqual({ inputTokens: 120, outputTokens: 40 });
    expect(response.stopReason).toBe('tool_calls');
  });

  it('rejects malformed output and explains blocked requests', () => {
    const invalid = (data: unknown) => {
      try {
        fromGeminiResponse(data);
      } catch (error) {
        return error instanceof ProviderError ? error.kind : 'other';
      }
      return 'accepted';
    };
    expect(invalid('nope')).toBe('invalid_response');
    expect(invalid({ candidates: [] })).toBe('invalid_response');
    expect(invalid({ promptFeedback: { blockReason: 'SAFETY' } })).toBe('invalid_response');
    expect(
      invalid({
        candidates: [{ content: { parts: [{ functionCall: { name: 'x', args: 'rm -rf' } }] } }],
      }),
    ).toBe('invalid_response');
    expect(
      invalid({ candidates: [{ content: { parts: [{ functionCall: { args: {} } }] } }] }),
    ).toBe('invalid_response');
    expect(
      invalid({
        candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'cut' }] } }],
      }),
    ).toBe('accepted');
  });
});

describe('transport (to the local provider service only)', () => {
  const fake = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher: typeof fetch = (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        init,
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    };
    return { calls, fetcher };
  };

  it('posts to the service with the client header and no key', async () => {
    const { calls, fetcher } = fake(200, {
      response: { candidates: [{ content: { parts: [{ text: 'Hi.' }] } }] },
    });
    const provider = createGeminiProvider({ fetch: fetcher });
    const response = await provider.complete(request, { signal: new AbortController().signal });
    expect(response.text).toBe('Hi.');
    expect(calls[0]?.url).toBe('/api/provider-service/gemini/generate');
    expect(calls[0]?.init?.headers).toMatchObject(CLIENT_HEADER);
    expect(typeof calls[0]?.init?.body === 'string' ? calls[0].init.body : '').not.toMatch(
      /googleapis|api[-_]?key/i,
    );
  });

  it('maps service errors to provider error kinds', async () => {
    const cases: [number, unknown, string][] = [
      [
        401,
        { error: { kind: 'authentication', message: 'The Gemini API key was rejected.' } },
        'authentication',
      ],
      [429, { error: { kind: 'rate_limited', message: 'Slow down.' } }, 'rate_limited'],
      [503, { error: { kind: 'unavailable', message: 'Down.' } }, 'unavailable'],
      [504, { error: { kind: 'timeout', message: 'Too slow.' } }, 'timeout'],
      [500, 'garbage', 'unknown'],
    ];
    for (const [status, body, kind] of cases) {
      const provider = createGeminiProvider({ fetch: fake(status, body).fetcher });
      await expect(
        provider.complete(request, { signal: new AbortController().signal }),
      ).rejects.toMatchObject({ kind });
    }
  });

  it('carries the provider’s retry-after on rate limits', async () => {
    const provider = createGeminiProvider({
      fetch: fake(429, {
        error: { kind: 'rate_limited', message: 'Slow down.', retryAfterMs: 37_000 },
      }).fetcher,
    });
    await expect(
      provider.complete(request, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 37_000,
    });
  });

  it('reports a missing credential or an unreachable service before any call', async () => {
    const missing = createGeminiProvider({
      fetch: fake(200, { providers: { gemini: { configured: false, source: null } } }).fetcher,
    });
    expect(await missing.checkReady(new AbortController().signal)).toMatchObject({
      ok: false,
      kind: 'missing_credential',
    });
    const down = createGeminiProvider({
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    expect(await down.checkReady(new AbortController().signal)).toMatchObject({
      ok: false,
      kind: 'unavailable',
    });
    await expect(
      down.complete(request, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('reports cancellation when the signal aborts the call', async () => {
    const controller = new AbortController();
    const provider = createGeminiProvider({
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    });
    const pending = provider.complete(request, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
