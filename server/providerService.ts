import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPlausibleKey, type CredentialStore } from './credentialStore.ts';
import { routeConnections, view, type ConnectionStore } from './connections.ts';
import { readJson, scrub, send, ServiceError } from './http.ts';

export { scrub };

/*
 * The Project HQ provider service (Phase 2.1).
 *
 * The one process that holds model-provider API keys and calls the provider.
 * The browser app reaches it through the dev/preview server's proxy at
 * /api/provider-service and never sees a key: the credential endpoints are
 * write-only, and errors are scrubbed of anything key-like.
 *
 * It is a LOCAL development service: it binds to 127.0.0.1 and refuses
 *  - any Host other than localhost / 127.0.0.1 / [::1] (DNS rebinding),
 *  - any Origin not on the allow-list (other websites),
 *  - any request without the X-Project-HQ-Client header (forces a CORS
 *    preflight for cross-site callers, which this service never approves).
 * It is not an authenticated multi-user backend; see docs/PHASE_2_1_REPORT.md.
 */

export const SERVICE_PREFIX = '/api/provider-service';
const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{0,99}$/;
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export interface ProviderServiceOptions {
  readonly credentials: CredentialStore;
  readonly allowedOrigins: readonly string[];
  readonly fetch?: typeof fetch;
  /** Gemini API base, e.g. https://generativelanguage.googleapis.com */
  readonly geminiBase?: string;
  /** Upper bound on one upstream call (ms). */
  readonly upstreamTimeoutMs?: number;
  /** OpenAI-compatible model connections (Phase 2.2: Ollama, LM Studio, OpenAI, …). */
  readonly connections?: ConnectionStore;
  /** Upper bound on one call to a connection (local models can be slow). */
  readonly connectionTimeoutMs?: number;
}

/** The exhausted quota, e.g. "GenerateRequestsPerDayPerProjectPerModel-FreeTier, limit 20". */
export function quotaOf(body: unknown): string | null {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return null;
  for (const detail of details as unknown[]) {
    const violations = (detail as { violations?: unknown } | null)?.violations;
    if (!Array.isArray(violations)) continue;
    for (const violation of violations as unknown[]) {
      const id = (violation as { quotaId?: unknown } | null)?.quotaId;
      const value = (violation as { quotaValue?: unknown } | null)?.quotaValue;
      if (typeof id === 'string' && /^[A-Za-z0-9-]{1,120}$/.test(id)) {
        return typeof value === 'string' && /^\d{1,12}$/.test(value) ? `${id}, limit ${value}` : id;
      }
    }
  }
  return null;
}

/** Gemini's RetryInfo ("37s" or "1.5s"), in ms, if present. */
export function retryAfterOf(body: unknown): number | null {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return null;
  for (const detail of details as unknown[]) {
    const delay = (detail as { retryDelay?: unknown } | null)?.retryDelay;
    if (typeof delay === 'string') {
      const match = /^(\d+(?:\.\d+)?)s$/.exec(delay);
      if (match) return Math.round(Number(match[1]) * 1000);
    }
  }
  return null;
}

/** Maps a Gemini HTTP failure to a kind the browser understands. */
function upstreamError(status: number, message: string): ServiceError {
  if (status === 400) {
    return /api key/i.test(message)
      ? new ServiceError(401, 'authentication', 'The Gemini API key was rejected.')
      : new ServiceError(400, 'invalid_request', `Gemini rejected the request: ${message}`);
  }
  if (status === 401 || status === 403) {
    return new ServiceError(
      401,
      'authentication',
      'The Gemini API key was rejected or lacks access.',
    );
  }
  if (status === 404)
    return new ServiceError(400, 'invalid_request', `Gemini: ${message || 'model not found'}`);
  if (status === 429)
    return new ServiceError(
      429,
      'rate_limited',
      'Gemini rate limit or quota reached. Try again later.',
    );
  if (status >= 500)
    return new ServiceError(503, 'unavailable', 'Gemini is temporarily unavailable.');
  return new ServiceError(502, 'unknown', `Gemini answered ${String(status)}.`);
}

export function createProviderService(options: ProviderServiceOptions) {
  const upstream = options.fetch ?? ((input, init) => fetch(input, init));
  const base = (options.geminiBase ?? 'https://generativelanguage.googleapis.com').replace(
    /\/$/,
    '',
  );
  const timeoutMs = options.upstreamTimeoutMs ?? 120_000;
  const origins = new Set(options.allowedOrigins);

  /** Calls Gemini with the stored key; aborts on client disconnect or timeout. */
  async function gemini(
    path: string,
    init: RequestInit,
    clientGone: AbortSignal,
  ): Promise<unknown> {
    const key = await options.credentials.resolve('gemini');
    if (!key) {
      throw new ServiceError(
        412,
        'missing_credential',
        'No Gemini API key is configured in the provider service.',
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort('timeout');
    }, timeoutMs);
    const onGone = () => {
      controller.abort('client');
    };
    clientGone.addEventListener('abort', onGone, { once: true });
    try {
      let response: Response;
      try {
        response = await upstream(`${base}${path}`, {
          ...init,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.reason === 'timeout') {
          throw new ServiceError(504, 'timeout', 'Gemini did not answer in time.');
        }
        if (controller.signal.aborted)
          throw new ServiceError(499, 'unknown', 'The caller went away.');
        throw new ServiceError(503, 'unavailable', 'Gemini could not be reached.');
      }
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        // handled below
      }
      if (!response.ok) {
        const message =
          typeof body === 'object' && body !== null && 'error' in body
            ? (body as { error?: { message?: unknown } }).error?.message
            : undefined;
        const raw = typeof message === 'string' ? message : '';
        const failure = upstreamError(response.status, scrub(raw, key));
        failure.retryAfterMs = retryAfterOf(body);
        const quota = quotaOf(body);
        if (failure.kind === 'rate_limited' && quota) {
          failure.message = `Gemini quota reached (${quota}).`;
        }
        throw failure;
      }
      if (body === null)
        throw new ServiceError(
          502,
          'invalid_response',
          'Gemini returned something that is not JSON.',
        );
      return body;
    } finally {
      clearTimeout(timer);
      clientGone.removeEventListener('abort', onGone);
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse, clientGone: AbortSignal) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.startsWith(SERVICE_PREFIX)
      ? url.pathname.slice(SERVICE_PREFIX.length)
      : null;
    if (path === null) throw new ServiceError(404, 'invalid_request', 'Not found.');
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/status') {
      send(res, 200, {
        providers: { gemini: await options.credentials.status('gemini') },
        connections: options.connections ? (await options.connections.list()).map(view) : [],
      });
      return;
    }
    if (
      options.connections &&
      (await routeConnections(
        {
          store: options.connections,
          fetch: upstream,
          timeoutMs: options.connectionTimeoutMs ?? 300_000,
        },
        method,
        path,
        req,
        res,
        clientGone,
      ))
    ) {
      return;
    }
    if (path === '/credentials/gemini' && method === 'PUT') {
      const body = await readJson(req);
      const key =
        typeof body === 'object' && body !== null ? (body as { key?: unknown }).key : undefined;
      if (!isPlausibleKey(key)) {
        throw new ServiceError(
          400,
          'invalid_request',
          'That does not look like an API key (16–256 visible characters, no spaces).',
        );
      }
      await options.credentials.save('gemini', key);
      // Write-only: the key is never echoed.
      send(res, 200, { providers: { gemini: await options.credentials.status('gemini') } });
      return;
    }
    if (path === '/credentials/gemini' && method === 'DELETE') {
      const removed = await options.credentials.remove('gemini');
      if (removed === 'environment') {
        throw new ServiceError(
          409,
          'invalid_request',
          'The key comes from the GEMINI_API_KEY environment variable; remove it there.',
        );
      }
      send(res, 200, { providers: { gemini: await options.credentials.status('gemini') } });
      return;
    }
    if (method === 'GET' && path === '/gemini/models') {
      const body = await gemini('/v1beta/models?pageSize=200', { method: 'GET' }, clientGone);
      const models = Array.isArray((body as { models?: unknown }).models)
        ? (body as { models: unknown[] }).models
            .filter(
              (
                model,
              ): model is {
                name: string;
                displayName?: string;
                supportedGenerationMethods?: string[];
              } =>
                typeof model === 'object' &&
                model !== null &&
                typeof (model as { name?: unknown }).name === 'string' &&
                Array.isArray(
                  (model as { supportedGenerationMethods?: unknown }).supportedGenerationMethods,
                ) &&
                (
                  model as { supportedGenerationMethods: unknown[] }
                ).supportedGenerationMethods.includes('generateContent'),
            )
            .map((model) => ({
              id: model.name.replace(/^models\//, ''),
              label: typeof model.displayName === 'string' ? model.displayName : model.name,
            }))
        : [];
      send(res, 200, { models });
      return;
    }
    if (method === 'POST' && path === '/gemini/test') {
      await gemini('/v1beta/models?pageSize=1', { method: 'GET' }, clientGone);
      send(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && path === '/gemini/generate') {
      const body = await readJson(req);
      const model =
        typeof body === 'object' && body !== null ? (body as { model?: unknown }).model : undefined;
      const request =
        typeof body === 'object' && body !== null
          ? (body as { request?: unknown }).request
          : undefined;
      const name = typeof model === 'string' ? model.replace(/^models\//, '') : '';
      if (!MODEL_NAME.test(name))
        throw new ServiceError(400, 'invalid_request', 'The model name is not valid.');
      if (typeof request !== 'object' || request === null || Array.isArray(request)) {
        throw new ServiceError(400, 'invalid_request', 'The request must be an object.');
      }
      const response = await gemini(
        `/v1beta/models/${encodeURIComponent(name)}:generateContent`,
        { method: 'POST', body: JSON.stringify(request) },
        clientGone,
      );
      send(res, 200, { response });
      return;
    }
    throw new ServiceError(404, 'invalid_request', 'Not found.');
  }

  /** The Node request handler. */
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) gone.abort();
    });
    try {
      if (!LOOPBACK_HOST.test(req.headers.host ?? '')) {
        throw new ServiceError(403, 'invalid_request', 'Only local requests are accepted.');
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.has(origin)) {
        throw new ServiceError(
          403,
          'invalid_request',
          'This origin may not use the provider service.',
        );
      }
      if (req.method !== 'GET' && origin === undefined) {
        throw new ServiceError(
          403,
          'invalid_request',
          'Requests that change something must come from the app.',
        );
      }
      if (req.headers['x-project-hq-client'] !== '1') {
        // Includes CORS preflights (OPTIONS): nothing here ever approves one.
        throw new ServiceError(403, 'invalid_request', 'Missing client header.');
      }
      await route(req, res, gone.signal);
    } catch (error) {
      const failure =
        error instanceof ServiceError
          ? error
          : new ServiceError(500, 'unknown', 'The provider service failed.');
      if (!res.headersSent && !gone.signal.aborted) {
        send(res, failure.status, {
          error: {
            kind: failure.kind,
            message: failure.message,
            ...(failure.retryAfterMs !== null ? { retryAfterMs: failure.retryAfterMs } : {}),
          },
        });
      }
    }
  };
}
