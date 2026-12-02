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

/*
 * Google Gemini adapter (Phase 2.1), behind the provider-neutral ModelProvider.
 *
 * The browser never talks to Google and never holds the key: requests go to the
 * local Project HQ provider service (server/providerService.ts), which adds the
 * credential and forwards to the Gemini `generateContent` API. This module only
 * translates between the runtime's types and Gemini's JSON, and validates every
 * response before the runtime sees it.
 */

export const GEMINI_PROVIDER_ID = 'gemini';
/** Path prefix of the provider service, proxied by the dev/preview server. */
export const PROVIDER_SERVICE_PATH = '/api/provider-service';
/** Required on every call: makes cross-site requests fail the CORS preflight. */
export const CLIENT_HEADER = { 'X-Project-HQ-Client': '1' } as const;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/* ───────────────────────── Request translation ───────────────────────── */

const GEMINI_TYPES: Record<ToolSchema['type'], string> = {
  object: 'OBJECT',
  string: 'STRING',
  integer: 'INTEGER',
  number: 'NUMBER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
};

export function toGeminiSchema(schema: ToolSchema): Json {
  const out: Json = { type: GEMINI_TYPES[schema.type] };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = [...schema.enum];
  if (schema.nullable) out.nullable = true;
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, toGeminiSchema(value)]),
    );
    if (schema.required && schema.required.length > 0) out.required = [...schema.required];
  }
  return out;
}

/** IDs we made up (Gemini sent none) are not echoed back. */
const LOCAL_ID = 'local:';

function contentOf(message: ModelMessage): Json {
  switch (message.role) {
    case 'user':
      return { role: 'user', parts: [{ text: message.content }] };
    case 'assistant': {
      // Echo the model's own parts verbatim (they carry call signatures).
      if (Array.isArray(message.raw) && message.raw.length > 0) {
        return { role: 'model', parts: message.raw as unknown[] };
      }
      const parts: Json[] = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.calls) {
        parts.push({
          functionCall: {
            name: call.name,
            args: call.args,
            ...(call.id.startsWith(LOCAL_ID) ? {} : { id: call.id }),
          },
        });
      }
      return { role: 'model', parts: parts.length > 0 ? parts : [{ text: '' }] };
    }
    case 'tool':
      return {
        role: 'user',
        parts: message.results.map((result) => ({
          functionResponse: {
            name: result.name,
            ...(result.callId.startsWith(LOCAL_ID) ? {} : { id: result.callId }),
            response: { result: result.content },
          },
        })),
      };
  }
}

export function toGeminiRequest(request: ModelRequest): Json {
  const body: Json = {
    contents: request.messages.map(contentOf),
    generationConfig: { maxOutputTokens: request.config.maxOutputTokens },
  };
  if (request.system) body.systemInstruction = { parts: [{ text: request.system }] };
  if (request.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: toGeminiSchema(tool.parameters),
        })),
      },
    ];
  }
  return body;
}

/* ───────────────────────── Response translation ───────────────────────── */

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;

/** Validates a generateContent response and turns it into a ModelResponse. */
export function fromGeminiResponse(data: unknown): ModelResponse {
  if (!isRecord(data))
    throw new ProviderError(
      'invalid_response',
      'The provider returned something that is not JSON.',
    );
  const candidates = data.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    const feedback = isRecord(data.promptFeedback) ? data.promptFeedback.blockReason : undefined;
    throw new ProviderError(
      'invalid_response',
      typeof feedback === 'string'
        ? `The provider refused the request (${feedback}).`
        : 'The provider returned no answer.',
    );
  }
  const candidate: unknown = candidates[0];
  if (!isRecord(candidate))
    throw new ProviderError('invalid_response', 'The provider’s answer was malformed.');
  const finishReason = typeof candidate.finishReason === 'string' ? candidate.finishReason : 'STOP';
  const content = isRecord(candidate.content) ? candidate.content : { parts: [] };
  const parts: unknown[] = Array.isArray(content.parts) ? (content.parts as unknown[]) : [];

  const texts: string[] = [];
  const calls: ModelCall[] = [];
  parts.forEach((part, index) => {
    if (!isRecord(part))
      throw new ProviderError('invalid_response', 'The provider’s answer had a malformed part.');
    // Private reasoning ("thought" parts) is never surfaced.
    if (typeof part.text === 'string' && part.thought !== true) texts.push(part.text);
    if (part.functionCall !== undefined) {
      const call = part.functionCall;
      if (!isRecord(call) || typeof call.name !== 'string' || call.name === '') {
        throw new ProviderError('invalid_response', 'The provider proposed a malformed tool call.');
      }
      const args = call.args ?? {};
      if (!isRecord(args)) {
        throw new ProviderError(
          'invalid_response',
          `The tool call "${call.name}" had arguments that are not an object.`,
        );
      }
      calls.push({
        id: typeof call.id === 'string' && call.id !== '' ? call.id : `${LOCAL_ID}${String(index)}`,
        name: call.name.slice(0, 100),
        args,
      });
    }
  });
  if (parts.length === 0 && finishReason !== 'STOP' && finishReason !== 'MAX_TOKENS') {
    throw new ProviderError(
      'invalid_response',
      `The provider stopped without an answer (${finishReason}).`,
    );
  }
  const usage = isRecord(data.usageMetadata) ? data.usageMetadata : {};
  return {
    text: texts.join('').trim(),
    calls,
    usage: {
      inputTokens: count(usage.promptTokenCount),
      outputTokens: count(usage.candidatesTokenCount) + count(usage.thoughtsTokenCount),
    },
    stopReason:
      calls.length > 0 ? 'tool_calls' : finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end',
    raw: parts,
  };
}

/* ───────────────────────── Transport (to the provider service) ───────────────────────── */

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

/** The service's error envelope, re-validated (never trusted blindly). */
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
    typeof error.retryAfterMs === 'number' &&
    Number.isFinite(error.retryAfterMs) &&
    error.retryAfterMs >= 0
      ? error.retryAfterMs
      : null;
  return new ProviderError(
    kind,
    message,
    kind === 'rate_limited' || kind === 'unavailable',
    retryAfterMs,
  );
}

export interface GeminiProviderOptions {
  readonly endpoint?: string;
  readonly fetch?: typeof fetch;
}

export function createGeminiProvider(options: GeminiProviderOptions = {}): ModelProvider {
  const base = options.endpoint ?? PROVIDER_SERVICE_PATH;
  const send = options.fetch ?? ((input, init) => fetch(input, init));

  const post = async (path: string, body: unknown, signal: AbortSignal): Promise<unknown> => {
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CLIENT_HEADER },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      if (signal.aborted) throw new ProviderError('cancelled', 'The call was stopped.');
      throw new ProviderError(
        'unavailable',
        'The Project HQ provider service is not reachable. Start it with "npm run provider-service".',
        true,
      );
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      if (signal.aborted) throw new ProviderError('cancelled', 'The call was stopped.');
      throw new ProviderError(
        'invalid_response',
        'The provider service returned something that is not JSON.',
      );
    }
    if (!response.ok) throw serviceError(json, response.status);
    return json;
  };

  return {
    id: GEMINI_PROVIDER_ID,
    label: 'Google Gemini',
    reportsCost: false,
    async checkReady(signal): Promise<ProviderReadiness> {
      try {
        const response = await send(`${base}/status`, { headers: CLIENT_HEADER, signal });
        const body: unknown = await response.json();
        const gemini =
          isRecord(body) && isRecord(body.providers) ? body.providers.gemini : undefined;
        if (!response.ok || !isRecord(gemini)) {
          return {
            ok: false,
            kind: 'unavailable',
            message: 'The provider service did not report its status.',
          };
        }
        return gemini.configured === true
          ? { ok: true }
          : {
              ok: false,
              kind: 'missing_credential',
              message:
                'No Gemini API key is configured in the provider service. Add one in Settings → AI provider.',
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
      const data = await post(
        '/gemini/generate',
        { model: request.config.model, request: toGeminiRequest(request) },
        context.signal,
      );
      return fromGeminiResponse(isRecord(data) ? data.response : undefined);
    },
  };
}
