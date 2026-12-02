import { describe, expect, it } from 'vitest';
import { ProviderError, type ModelRequest } from '@/runtime/provider';
import {
  createOpenAiCompatibleProvider,
  fromOpenAiResponse,
  toOpenAiRequest,
} from './openaiCompatible';

/* The OpenAI-compatible adapter (Phase 2.2): Ollama, LM Studio, OpenAI, OpenRouter … */

const request: ModelRequest = {
  config: { model: 'qwen3:8b', maxOutputTokens: 512 },
  system: 'Rules.',
  tools: [
    {
      name: 'read_task',
      description: 'One task.',
      parameters: {
        type: 'object',
        properties: { task_id: { type: 'string', description: 'ID', nullable: true } },
        required: ['task_id'],
      },
    },
  ],
  messages: [
    { role: 'user', content: 'Do it.' },
    {
      role: 'assistant',
      content: '',
      calls: [{ id: 'call_1', name: 'read_task', args: { task_id: 'task_1' } }],
      raw: null,
    },
    {
      role: 'tool',
      results: [
        { callId: 'call_1', name: 'read_task', content: { untrusted_data: { title: 'X' } } },
      ],
    },
  ],
};

describe('request translation', () => {
  it('builds chat-completions messages and tools', () => {
    const body = toOpenAiRequest(request);
    expect(body).toMatchObject({ model: 'qwen3:8b', max_tokens: 512, stream: false });
    expect(body.messages).toEqual([
      { role: 'system', content: 'Rules.' },
      { role: 'user', content: 'Do it.' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'read_task', arguments: '{"task_id":"task_1"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        name: 'read_task',
        content: '{"untrusted_data":{"title":"X"}}',
      },
    ]);
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'read_task',
          description: 'One task.',
          parameters: {
            type: 'object',
            properties: { task_id: { type: 'string', description: 'ID' } },
            required: ['task_id'],
          },
        },
      },
    ]);
  });
});

describe('response validation', () => {
  it('parses text, tool calls (string or object arguments) and usage', () => {
    const response = fromOpenAiResponse({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: 'Looking.',
            tool_calls: [
              {
                id: 'a',
                type: 'function',
                function: { name: 'read_task', arguments: '{"task_id":"task_1"}' },
              },
              { type: 'function', function: { name: 'list_projects', arguments: {} } },
              {
                id: 'c',
                type: 'function',
                function: { name: 'read_task', arguments: '{not json' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 90, completion_tokens: 12 },
    });
    expect(response.text).toBe('Looking.');
    expect(response.calls).toEqual([
      { id: 'a', name: 'read_task', args: { task_id: 'task_1' } },
      { id: 'local:1', name: 'list_projects', args: {} },
      { id: 'c', name: 'read_task', args: {} }, // malformed JSON: no arguments, the tool reports it
    ]);
    expect(response.usage).toEqual({ inputTokens: 90, outputTokens: 12 });
    expect(response.stopReason).toBe('tool_calls');
  });

  it('rejects malformed answers and reports a cut-off', () => {
    const kind = (data: unknown) => {
      try {
        fromOpenAiResponse(data);
        return 'accepted';
      } catch (error) {
        return error instanceof ProviderError ? error.kind : 'other';
      }
    };
    expect(kind('nope')).toBe('invalid_response');
    expect(kind({ choices: [] })).toBe('invalid_response');
    expect(
      kind({ choices: [{ message: { tool_calls: [{ function: { arguments: '{}' } }] } }] }),
    ).toBe('invalid_response');
    expect(
      fromOpenAiResponse({ choices: [{ finish_reason: 'length', message: { content: 'cut' } }] })
        .stopReason,
    ).toBe('max_tokens');
  });
});

describe('transport', () => {
  it('posts to its connection on the local service, never to the endpoint directly', async () => {
    const calls: string[] = [];
    const provider = createOpenAiCompatibleProvider({
      connectionId: 'ollama',
      label: 'Ollama',
      fetch: (input) => {
        calls.push(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        return Promise.resolve(
          new Response(
            JSON.stringify({ response: { choices: [{ message: { content: 'Hi.' } }] } }),
            { status: 200 },
          ),
        );
      },
    });
    expect(provider.id).toBe('oai-ollama');
    expect((await provider.complete(request, { signal: new AbortController().signal })).text).toBe(
      'Hi.',
    );
    expect(calls).toEqual(['/api/provider-service/connections/ollama/chat']);
  });

  it('is ready only while its connection exists', async () => {
    const status = (connections: unknown[]) =>
      createOpenAiCompatibleProvider({
        connectionId: 'ollama',
        label: 'Ollama',
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify({ providers: {}, connections }), { status: 200 }),
          ),
      }).checkReady(new AbortController().signal);
    expect(await status([{ id: 'ollama' }])).toEqual({ ok: true });
    expect(await status([])).toMatchObject({ ok: false, kind: 'unavailable' });
  });
});
