import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPlausibleKey } from './credentialStore.ts';
import { readJson, scrub, send, ServiceError } from './http.ts';

/*
 * Model connections (Phase 2.2): any endpoint that speaks the OpenAI-compatible
 * chat-completions API, local or remote:
 *
 *   Ollama      http://localhost:11434/v1      (no key)
 *   LM Studio   http://localhost:1234/v1       (no key)
 *   llama.cpp / vLLM / LocalAI                  (usually no key)
 *   OpenAI      https://api.openai.com/v1      (key)
 *   OpenRouter, Groq, Together, Mistral, DeepSeek, …  (key)
 *
 * Same rules as the Gemini key: keys live only here (owner-only file), the
 * browser can set, replace or remove them but never read them back, and a key
 * is only ever sent to the base URL it was saved with: changing a connection's
 * URL drops its key unless a new one is given. Plain http is accepted only for
 * this computer or the local network; anything else must be https.
 */

export interface Connection {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly key: string | null;
}

/** What the browser may see about a connection. */
export interface ConnectionView {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly hasKey: boolean;
}

export const view = (connection: Connection): ConnectionView => ({
  id: connection.id,
  label: connection.label,
  baseUrl: connection.baseUrl,
  hasKey: connection.key !== null,
});

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PRIVATE_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i;

/** A usable base URL (no credentials, query or fragment), or an error message. */
export function checkBaseUrl(
  value: unknown,
): { ok: true; url: string } | { ok: false; message: string } {
  if (typeof value !== 'string' || value.length > 300)
    return { ok: false, message: 'Enter the base URL.' };
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { ok: false, message: 'That is not a valid URL.' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { ok: false, message: 'The URL may not contain a user, password, query or fragment.' };
  }
  if (url.protocol === 'http:' && !PRIVATE_HOST.test(url.hostname)) {
    return {
      ok: false,
      message:
        'Use https for remote services (plain http only on this computer or your local network).',
    };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Only http and https URLs are supported.' };
  }
  return { ok: true, url: url.href.replace(/\/+$/, '') };
}

export interface ConnectionStore {
  list(): Promise<readonly Connection[]>;
  get(id: string): Promise<Connection | undefined>;
  save(connection: Connection): Promise<void>;
  remove(id: string): Promise<boolean>;
}

export function createFileConnectionStore(file: string): ConnectionStore {
  const readAll = async (): Promise<Connection[]> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      return Array.isArray(parsed)
        ? (parsed as Connection[]).filter(
            (item) =>
              typeof item.id === 'string' &&
              ID.test(item.id) &&
              typeof item.label === 'string' &&
              typeof item.baseUrl === 'string' &&
              (item.key === null || typeof item.key === 'string'),
          )
        : [];
    } catch {
      return [];
    }
  };
  const writeAll = async (all: readonly Connection[]) => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => undefined);
  };
  return {
    list: readAll,
    get: async (id) => (await readAll()).find((item) => item.id === id),
    async save(connection) {
      const all = await readAll();
      const index = all.findIndex((item) => item.id === connection.id);
      if (index === -1) all.push(connection);
      else all[index] = connection;
      await writeAll(all);
    },
    async remove(id) {
      const all = await readAll();
      const next = all.filter((item) => item.id !== id);
      if (next.length === all.length) return false;
      await writeAll(next);
      return true;
    },
  };
}

/** Maps an OpenAI-compatible HTTP failure to a kind the browser understands. */
function upstreamError(label: string, status: number, message: string): ServiceError {
  if (status === 401 || status === 403) {
    return new ServiceError(
      401,
      'authentication',
      `${label} rejected the API key (or it is missing).`,
    );
  }
  if (status === 404)
    return new ServiceError(
      400,
      'invalid_request',
      `${label}: ${message || 'not found (check the model name and base URL)'}`,
    );
  if (status === 429)
    return new ServiceError(429, 'rate_limited', `${label}: rate limit or quota reached.`);
  if (status >= 500)
    return new ServiceError(503, 'unavailable', `${label} is temporarily unavailable.`);
  if (status === 400 || status === 422)
    return new ServiceError(400, 'invalid_request', `${label} rejected the request: ${message}`);
  return new ServiceError(502, 'unknown', `${label} answered ${String(status)}.`);
}

export interface ConnectionRoutes {
  store: ConnectionStore;
  fetch: typeof fetch;
  timeoutMs: number;
}

async function call(
  routes: ConnectionRoutes,
  connection: Connection,
  path: string,
  init: RequestInit,
  clientGone: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort('timeout');
  }, routes.timeoutMs);
  const onGone = () => {
    controller.abort('client');
  };
  clientGone.addEventListener('abort', onGone, { once: true });
  try {
    let response: Response;
    try {
      response = await routes.fetch(`${connection.baseUrl}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(connection.key ? { Authorization: `Bearer ${connection.key}` } : {}),
        },
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.reason === 'timeout') {
        throw new ServiceError(504, 'timeout', `${connection.label} did not answer in time.`);
      }
      if (controller.signal.aborted)
        throw new ServiceError(499, 'unknown', 'The caller went away.');
      throw new ServiceError(
        503,
        'unavailable',
        `Could not reach ${connection.label} at ${new URL(connection.baseUrl).host}. Is it running?`,
      );
    }
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      // handled below
    }
    if (!response.ok) {
      const error = (body as { error?: unknown } | null)?.error;
      const raw =
        typeof error === 'string'
          ? error
          : typeof (error as { message?: unknown } | null)?.message === 'string'
            ? (error as { message: string }).message
            : '';
      const failure = upstreamError(connection.label, response.status, scrub(raw, connection.key));
      const retryAfter = Number(response.headers.get('retry-after'));
      if (Number.isFinite(retryAfter) && retryAfter > 0) failure.retryAfterMs = retryAfter * 1000;
      throw failure;
    }
    if (body === null) {
      throw new ServiceError(
        502,
        'invalid_response',
        `${connection.label} returned something that is not JSON.`,
      );
    }
    return body;
  } finally {
    clearTimeout(timer);
    clientGone.removeEventListener('abort', onGone);
  }
}

const MODEL = /^[\w.:/@+-]{1,200}$/;

/** Handles /connections/*; returns false when the path is not a connections route. */
export async function routeConnections(
  routes: ConnectionRoutes,
  method: string,
  path: string,
  req: IncomingMessage,
  res: ServerResponse,
  clientGone: AbortSignal,
): Promise<boolean> {
  const match = /^\/connections\/([a-z0-9-]+)(\/(models|test|chat))?$/.exec(path);
  if (!match) return false;
  const [, id = ''] = match;
  const action = match[3];
  if (!ID.test(id))
    throw new ServiceError(
      400,
      'invalid_request',
      'Connection IDs are lowercase letters, digits and dashes.',
    );

  if (!action && method === 'PUT') {
    const body = (await readJson(req)) as {
      label?: unknown;
      baseUrl?: unknown;
      key?: unknown;
    } | null;
    const label = typeof body?.label === 'string' ? body.label.trim() : '';
    if (label === '' || label.length > 60)
      throw new ServiceError(
        400,
        'invalid_request',
        'Give the connection a name (up to 60 characters).',
      );
    const checked = checkBaseUrl(body?.baseUrl);
    if (!checked.ok) throw new ServiceError(400, 'invalid_request', checked.message);
    const existing = await routes.store.get(id);
    let key: string | null;
    if (body?.key === null || body?.key === '') key = null;
    else if (body?.key === undefined) {
      // Keep the key only while the URL stays the same: a key never follows a new URL.
      key = existing?.baseUrl === checked.url ? existing.key : null;
    } else if (isPlausibleKey(body.key)) key = body.key;
    else
      throw new ServiceError(
        400,
        'invalid_request',
        'That does not look like an API key (16–256 visible characters, no spaces).',
      );
    await routes.store.save({ id, label, baseUrl: checked.url, key });
    send(res, 200, { connections: (await routes.store.list()).map(view) });
    return true;
  }
  if (!action && method === 'DELETE') {
    await routes.store.remove(id);
    send(res, 200, { connections: (await routes.store.list()).map(view) });
    return true;
  }
  const connection = await routes.store.get(id);
  if (!connection) throw new ServiceError(404, 'invalid_request', 'There is no such connection.');

  if (action === 'models' && method === 'GET') {
    const body = await call(routes, connection, '/models', { method: 'GET' }, clientGone);
    const data =
      (body as { data?: unknown; models?: unknown }).data ?? (body as { models?: unknown }).models;
    const models = Array.isArray(data)
      ? (data as unknown[])
          .map(
            (item) =>
              (item as { id?: unknown; name?: unknown } | null)?.id ??
              (item as { name?: unknown } | null)?.name,
          )
          .filter((name): name is string => typeof name === 'string' && MODEL.test(name))
          .map((name) => ({ id: name, label: name }))
      : [];
    send(res, 200, { models: models.slice(0, 500) });
    return true;
  }
  if (action === 'test' && method === 'POST') {
    await call(routes, connection, '/models', { method: 'GET' }, clientGone);
    send(res, 200, { ok: true });
    return true;
  }
  if (action === 'chat' && method === 'POST') {
    const body = (await readJson(req)) as { request?: unknown } | null;
    const request = body?.request as { model?: unknown } | undefined;
    if (
      typeof request !== 'object' ||
      Array.isArray(request) ||
      typeof request.model !== 'string' ||
      !MODEL.test(request.model)
    ) {
      throw new ServiceError(400, 'invalid_request', 'The request needs a valid model name.');
    }
    const response = await call(
      routes,
      connection,
      '/chat/completions',
      { method: 'POST', body: JSON.stringify(request) },
      clientGone,
    );
    send(res, 200, { response });
    return true;
  }
  throw new ServiceError(404, 'invalid_request', 'Not found.');
}
