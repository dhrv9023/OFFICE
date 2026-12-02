/*
 * Client for the local provider service (Phase 2.1), used by the founder's
 * settings screens. Write-only for credentials: there is no call that returns a
 * key, because the service has no such endpoint. A key passes through this
 * module exactly once, in the body of `saveCredential`, and is never stored.
 */

const BASE = '/api/provider-service';
const HEADER = { 'X-Project-HQ-Client': '1' } as const;

export interface CredentialStatus {
  readonly configured: boolean;
  /** 'environment' when the service reads GEMINI_API_KEY (cannot be removed from the app). */
  readonly source: 'environment' | 'file' | null;
}

/** A model connection as the browser may see it: never its key. */
export interface ConnectionInfo {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly hasKey: boolean;
}

export interface ServiceStatus {
  readonly gemini: CredentialStatus;
  readonly connections: readonly ConnectionInfo[];
}

export type ServiceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly kind: string; readonly message: string };

const UNREACHABLE: ServiceResult<never> = {
  ok: false,
  kind: 'unavailable',
  message:
    'The Project HQ provider service is not running. Start it with "npm run provider-service".',
};

async function call<T>(
  path: string,
  init: RequestInit,
  pick: (body: Record<string, unknown>) => T,
): Promise<ServiceResult<T>> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { ...HEADER, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch {
    return UNREACHABLE;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return response.status === 502 || response.status === 504
      ? UNREACHABLE
      : {
          ok: false,
          kind: 'unknown',
          message: `The provider service answered ${String(response.status)}.`,
        };
  }
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const error = (record.error ?? {}) as { kind?: unknown; message?: unknown };
    return {
      ok: false,
      kind: typeof error.kind === 'string' ? error.kind : 'unknown',
      message:
        typeof error.message === 'string'
          ? error.message
          : `The provider service answered ${String(response.status)}.`,
    };
  }
  return { ok: true, value: pick(record) };
}

const geminiStatus = (body: Record<string, unknown>): CredentialStatus => {
  const providers = (body.providers ?? {}) as {
    gemini?: { configured?: unknown; source?: unknown };
  };
  const source = providers.gemini?.source;
  return {
    configured: providers.gemini?.configured === true,
    source: source === 'environment' || source === 'file' ? source : null,
  };
};

const connectionsOf = (body: Record<string, unknown>): readonly ConnectionInfo[] =>
  Array.isArray(body.connections)
    ? (body.connections as unknown[]).filter(
        (item): item is ConnectionInfo =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as ConnectionInfo).id === 'string' &&
          typeof (item as ConnectionInfo).label === 'string' &&
          typeof (item as ConnectionInfo).baseUrl === 'string' &&
          typeof (item as ConnectionInfo).hasKey === 'boolean',
      )
    : [];

/** Service paths for a provider: Gemini, or a model connection (`oai-<id>`). */
const pathsFor = (providerId: string) =>
  providerId.startsWith('oai-')
    ? {
        models: `/connections/${encodeURIComponent(providerId.slice(4))}/models`,
        test: `/connections/${encodeURIComponent(providerId.slice(4))}/test`,
      }
    : { models: '/gemini/models', test: '/gemini/test' };

export const providerService = {
  /** Gemini key status and the model connections (Phase 2.2). */
  overview: () =>
    call('/status', { method: 'GET' }, (body): ServiceStatus => ({
      gemini: geminiStatus(body),
      connections: connectionsOf(body),
    })),
  /**
   * Adds or updates a model connection. `key`: a new key; `null` removes it;
   * omitted keeps it, but only while the URL is unchanged (a key never follows a
   * new URL). The key is sent once and never returned.
   */
  saveConnection: (
    id: string,
    connection: { label: string; baseUrl: string; key?: string | null },
  ) =>
    call(
      `/connections/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(connection) },
      connectionsOf,
    ),
  removeConnection: (id: string) =>
    call(`/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }, connectionsOf),
  /** Test any provider (Gemini or a connection). */
  testProvider: (providerId: string) =>
    call(pathsFor(providerId).test, { method: 'POST', body: '{}' }, () => true),
  /** Models any provider offers. */
  listProviderModels: (providerId: string) =>
    call(pathsFor(providerId).models, { method: 'GET' }, (body) =>
      Array.isArray(body.models)
        ? (body.models as unknown[])
            .filter(
              (model): model is { id: string; label: string } =>
                typeof model === 'object' &&
                model !== null &&
                typeof (model as { id?: unknown }).id === 'string' &&
                typeof (model as { label?: unknown }).label === 'string',
            )
            .slice(0, 500)
        : [],
    ),
  status: () => call('/status', { method: 'GET' }, geminiStatus),
  /** Sends the key to the service once. It is never returned or kept here. */
  saveCredential: (key: string) =>
    call('/credentials/gemini', { method: 'PUT', body: JSON.stringify({ key }) }, geminiStatus),
  removeCredential: () => call('/credentials/gemini', { method: 'DELETE' }, geminiStatus),
  testConnection: () => call('/gemini/test', { method: 'POST', body: '{}' }, () => true),
  listModels: () =>
    call('/gemini/models', { method: 'GET' }, (body) =>
      Array.isArray(body.models)
        ? (body.models as unknown[])
            .filter(
              (model): model is { id: string; label: string } =>
                typeof model === 'object' &&
                model !== null &&
                typeof (model as { id?: unknown }).id === 'string' &&
                typeof (model as { label?: unknown }).label === 'string',
            )
            .slice(0, 200)
        : [],
    ),
};
