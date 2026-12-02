import type { ModelCall, ModelMessage, ToolResult } from '@/domain/types';

/*
 * The provider boundary. The runtime talks to models only through these types;
 * an adapter (src/providers/) maps them to one provider's API. Phase 2.1 ships
 * one adapter (Google Gemini), reached through the local provider service so the
 * API key never enters the browser.
 */

export type { ModelCall, ModelMessage, ToolResult };

/** A JSON-Schema subset every provider can express. */
export interface ToolSchema {
  readonly type: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array';
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly properties?: Readonly<Record<string, ToolSchema>>;
  readonly required?: readonly string[];
  readonly items?: ToolSchema;
  readonly nullable?: boolean;
}

/** A tool the model may call: a scoped read, or an action proposal. */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolSchema;
}

/** Model settings taken from the employee's AgentConfig for one call. */
export interface ModelConfiguration {
  readonly model: string;
  /** Upper bound on output tokens for this call. */
  readonly maxOutputTokens: number;
}

export interface ModelRequest {
  readonly config: ModelConfiguration;
  /** Standing instructions: the runtime's rules plus the employee's brief. */
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  /** Only the tools this employee's current permissions allow. */
  readonly tools: readonly ToolDefinition[];
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Cost of this call in US dollars, when the provider reports it. */
  readonly costUsd?: number | undefined;
}

export interface ModelResponse {
  /** The model's visible text (never its private reasoning). */
  readonly text: string;
  /** Tool calls. Untrusted: the runtime validates every one. */
  readonly calls: readonly ModelCall[];
  readonly usage: TokenUsage;
  /** `end`: done; `tool_calls`: wants results back; `max_tokens`: cut off. */
  readonly stopReason: 'end' | 'tool_calls' | 'max_tokens';
  /** Provider-specific echo of this turn, sent back verbatim next time. Opaque. */
  readonly raw: unknown;
}

/** What a provider receives besides the request. */
export interface ProviderCallContext {
  /** Aborted on cancellation or timeout; adapters must pass it to their transport. */
  readonly signal: AbortSignal;
}

export type ProviderErrorKind =
  | 'authentication'
  | 'missing_credential'
  | 'rate_limited'
  | 'unavailable'
  | 'timeout'
  | 'invalid_request'
  | 'invalid_response'
  | 'cancelled'
  | 'unknown';

/** A failure reported by a provider adapter. Messages never contain credentials. */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  /** How long the provider asked us to wait before retrying, if it said. */
  readonly retryAfterMs: number | null;
  constructor(
    kind: ProviderErrorKind,
    message: string,
    retryable = false,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

export type ProviderReadiness =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind: 'missing_credential' | 'unavailable';
      readonly message: string;
    };

/** A model provider adapter. */
export interface ModelProvider {
  /** Stable ID used in AgentConfig.provider, e.g. "gemini". */
  readonly id: string;
  readonly label: string;
  /** Whether usage includes cost. If not, a cost budget cannot be enforced. */
  readonly reportsCost: boolean;
  /** Whether the provider can be called now (service reachable, credential held). */
  checkReady(signal: AbortSignal): Promise<ProviderReadiness>;
  complete(request: ModelRequest, context: ProviderCallContext): Promise<ModelResponse>;
}

/** Registered providers by ID. */
export interface ProviderRegistry {
  get(id: string): ModelProvider | undefined;
  list(): readonly ModelProvider[];
}

export function createProviderRegistry(providers: readonly ModelProvider[] = []): ProviderRegistry {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  return {
    get: (id) => byId.get(id),
    list: () => [...byId.values()],
  };
}

/** A registry whose extra providers can change at run time (Phase 2.2: model connections). */
export interface MutableProviderRegistry extends ProviderRegistry {
  /** Replaces the changeable providers; the fixed ones always stay. */
  replace(dynamic: readonly ModelProvider[]): void;
  subscribe(listener: () => void): () => void;
  /** Changes whenever the list changes (for UI subscriptions). */
  version(): number;
}

export function createMutableProviderRegistry(
  fixed: readonly ModelProvider[],
): MutableProviderRegistry {
  let all = new Map(fixed.map((provider) => [provider.id, provider]));
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    get: (id) => all.get(id),
    list: () => [...all.values()],
    replace(dynamic) {
      all = new Map([...fixed, ...dynamic].map((provider) => [provider.id, provider]));
      version += 1;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}
