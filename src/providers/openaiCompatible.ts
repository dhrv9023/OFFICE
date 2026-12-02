import type { ModelCall, ModelMessage } from '@/domain/types';
import {
  ProviderError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderErrorKind,
  type ProviderReadiness,
  type ToolSchema,
} from '@/runtime/provider';
import { CLIENT_HEADER, PROVIDER_SERVICE_PATH } from './gemini';

/*
 * OpenAI-compatible adapter (Phase 2.2), behind the provider-neutral
 * ModelProvider: one adapter for every model reachable through the
 * chat-completions API, local (Ollama, LM Studio, llama.cpp, vLLM) or hosted
 * (OpenAI, OpenRouter, Groq, …). Each model connection the founder adds in
 * Settings becomes one provider, `oai-<connection id>`.
 *
 * As with Gemini, the browser never talks to the endpoint and never holds its
 * key: requests go to the local provider service, which adds the key (if any).
 * The model must support tool (function) calling.
 */

export const CONNECTION_PREFIX = 'oai-';
export const providerIdFor = (connectionId: string) => `${CONNECTION_PREFIX}${connectionId}`;
export const connectionIdOf = (providerId: string) =>
  providerId.startsWith(CONNECTION_PREFIX) ? providerId.slice(CONNECTION_PREFIX.length) : null;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** JSON Schema as chat-completions tools expect it (`nullable` is not standard: dropped). */
export function toJsonSchema(schema: ToolSchema): Json {
  const out: Json = { type: schema.type };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = [...schema.enum];
  if (schema.items) out.items = toJsonSchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, toJsonSchema(value)]),
    );
    if (schema.required && schema.required.length > 0) out.required = [...schema.required];
  }
  return out;
}

const LOCAL_ID = 'local:';

function messagesOf(message: ModelMessage): Json[] {
  switch (message.role) {
    case 'user':
      return [{ role: 'user', content: message.content }];
    case 'assistant': {
      // Echo the model's own message when we have it (keeps provider-specific fields).
      if (isRecord(message.raw) && message.raw.role === 'assistant') return [message.raw];
      const out: Json = {
        role: 'assistant',
        content: message.content === '' ? null : message.content,
      };
      if (message.calls.length > 0) {
        out.tool_calls = message.calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }));
      }
      return [out];
    }
    case 'tool':
      return message.results.map((result) => ({
        role: 'tool',
        tool_call_id: result.callId,
        name: result.name,
        content: JSON.stringify(result.content),
      }));
  }
}

export function toOpenAiRequest(request: ModelRequest): Json {
  const body: Json = {
    model: request.config.model,
    messages: [
      ...(request.system ? [{ role: 'system', content: request.system }] : []),
      ...request.messages.flatMap(messagesOf),
    ],
    max_tokens: request.config.maxOutputTokens,
    stream: false,
  };
  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: toJsonSchema(tool.parameters),
      },
    }));
  }
  return body;
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;

/** Validates a chat-completions response and turns it into a ModelResponse. */
export function fromOpenAiResponse(data: unknown): ModelResponse {
  if (!isRecord(data))
    throw new ProviderError('invalid_response', 'The model returned something that is not JSON.');
  const choice: unknown = Array.isArray(data.choices) ? (data.choices as unknown[])[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new ProviderError('invalid_response', 'The model returned no answer.');
  }
  const message = choice.message;
  const text = typeof message.content === 'string' ? message.content : '';
  const calls: ModelCall[] = [];
  const toolCalls: unknown[] = Array.isArray(message.tool_calls)
    ? (message.tool_calls as unknown[])
    : [];
  toolCalls.forEach((raw, index) => {
    const fn = isRecord(raw) && isRecord(raw.function) ? raw.function : null;
    if (!fn || typeof fn.name !== 'string' || fn.name === '') {
      throw new ProviderError('invalid_response', 'The model proposed a malformed tool call.');
    }
    // Arguments arrive as a JSON string (some local servers send an object).
    let args: unknown = fn.arguments ?? {};
    if (typeof args === 'string') {
      try {
        args = args.trim() === '' ? {} : (JSON.parse(args) as unknown);
      } catch {
        // Malformed JSON: the call carries no arguments, so the tool reports what is missing.
        args = {};
      }
    }
    calls.push({
      id:
        isRecord(raw) && typeof raw.id === 'string' && raw.id !== ''
          ? raw.id
          : `${LOCAL_ID}${String(index)}`,
      name: fn.name.slice(0, 100),
      args: isRecord(args) ? args : {},
    });
  });
  const usage = isRecord(data.usage) ? data.usage : {};
  const finish = typeof choice.finish_reason === 'string' ? choice.finish_reason : 'stop';
  // Echo back exactly what the model said, with any synthesized call IDs filled in.
  const raw: Json = { ...message, role: 'assistant' };
  if (calls.length > 0) {
    raw.tool_calls = calls.map((call, index) => ({
      ...(isRecord(toolCalls[index]) ? toolCalls[index] : {}),
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
  }
  return {
    text: text.trim(),
    calls,
    usage: {
      inputTokens: count(usage.prompt_tokens),
      outputTokens: count(usage.completion_tokens),
    },
    stopReason: calls.length > 0 ? 'tool_calls' : finish === 'length' ? 'max_tokens' : 'end',
    raw,
  };
}

const KINDS: readonly ProviderErrorKind[] = [
  'authentication',
  'missing_credential',
  'rate_limited',
  'unavailable',
  'timeout',
  'invalid_request',
  'invalid_response',
  'unknown',
];

function serviceError(body: unknown, status: number): ProviderError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const kind =
    KINDS.find((candidate) => candidate === error.kind) ??
    (status === 503 ? 'unavailable' : 'unknown');
  const message =
    typeof error.message === 'string' && error.message !== ''
      ? error.message.slice(0, 300)
      : `The provider service answered ${String(status)}.`;
  const retryAfterMs =
    typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs)
      ? error.retryAfterMs
      : null;
  return new ProviderError(
    kind,
    message,
    kind === 'rate_limited' || kind === 'unavailable',
    retryAfterMs,
  );
}

export interface ConnectionProviderOptions {
  readonly connectionId: string;
  readonly label: string;
  readonly endpoint?: string;
  readonly fetch?: typeof fetch;
}

export function createOpenAiCompatibleProvider(options: ConnectionProviderOptions): ModelProvider {
  const base = `${options.endpoint ?? PROVIDER_SERVICE_PATH}/connections/${encodeURIComponent(options.connectionId)}`;
  const status = `${options.endpoint ?? PROVIDER_SERVICE_PATH}/status`;
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  return {
    id: providerIdFor(options.connectionId),
    label: options.label,
    reportsCost: false,
    async checkReady(signal): Promise<ProviderReadiness> {
      try {
        const response = await send(status, { headers: CLIENT_HEADER, signal });
        const body: unknown = await response.json();
        const connections =
          isRecord(body) && Array.isArray(body.connections) ? (body.connections as unknown[]) : [];
        return connections.some((item) => isRecord(item) && item.id === options.connectionId)
          ? { ok: true }
          : {
              ok: false,
              kind: 'unavailable',
              message: `The model connection "${options.label}" no longer exists.`,
            };
      } catch {
        return {
          ok: false,
          kind: 'unavailable',
          message:
            'The Project HQ provider service is not reachable. Start it with "npm run provider-service".',
        };
      }
    },
    async complete(request, context): Promise<ModelResponse> {
      let response: Response;
      try {
        response = await send(`${base}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...CLIENT_HEADER },
          body: JSON.stringify({ request: toOpenAiRequest(request) }),
          signal: context.signal,
        });
      } catch {
        if (context.signal.aborted) throw new ProviderError('cancelled', 'The call was stopped.');
        throw new ProviderError(
          'unavailable',
          'The Project HQ provider service is not reachable.',
          true,
        );
      }
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        if (context.signal.aborted) throw new ProviderError('cancelled', 'The call was stopped.');
        throw new ProviderError(
          'invalid_response',
          'The provider service returned something that is not JSON.',
        );
      }
      if (!response.ok) throw serviceError(json, response.status);
      return fromOpenAiResponse(isRecord(json) ? json.response : undefined);
    },
  };
}
