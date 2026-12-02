import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileConnectionStore } from './connections.ts';
import { createFileCredentialStore } from './credentialStore.ts';
import { createProviderService, scrub } from './providerService.ts';

/*
 * The local provider service (Phase 2.1), on a real HTTP server bound to
 * 127.0.0.1 with a fake upstream. No real Gemini call is made here.
 */

const KEY = 'AIzaTEST-not-a-real-key-0123456789';
const ORIGIN = 'http://localhost:5173';
let server: Server;
let base = '';
let file = '';
let upstream: { url: string; headers: Record<string, string>; body: unknown }[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(async () => {
  file = join(mkdtempSync(join(tmpdir(), 'phq-')), 'credentials.json');
  upstream = [];
  reply = { status: 200, body: { candidates: [] } };
  const handle = createProviderService({
    credentials: createFileCredentialStore({
      file,
      envVars: { gemini: 'GEMINI_TEST_KEY_UNSET' },
      env: {},
    }),
    allowedOrigins: [ORIGIN],
    connections: createFileConnectionStore(join(dirname(file), 'connections.json')),
    fetch: (input, init) => {
      upstream.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        headers: init?.headers as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }));
    },
  });
  server = createServer((req, res) => {
    void handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/provider-service`;
});

afterEach(async () => {
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
});

const app = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: {
      'X-Project-HQ-Client': '1',
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      ...(init.headers as object),
    },
  });

describe('credentials are write-only', () => {
  it('saves, reports, replaces and removes a key without ever returning it', async () => {
    expect(await (await app('/status')).json()).toEqual({
      providers: { gemini: { configured: false, source: null } },
      connections: [],
    });
    const saved = await app('/credentials/gemini', {
      method: 'PUT',
      body: JSON.stringify({ key: KEY }),
    });
    const text = await saved.text();
    expect(saved.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({
      providers: { gemini: { configured: true, source: 'file' } },
    });
    expect(readFileSync(file, 'utf8')).toContain(KEY);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
    const status = await (await app('/status')).text();
    expect(status).not.toContain(KEY);
    await app('/credentials/gemini', { method: 'DELETE' });
    expect(await (await app('/status')).json()).toEqual({
      providers: { gemini: { configured: false, source: null } },
      connections: [],
    });
  });

  it('refuses implausible keys', async () => {
    const response = await app('/credentials/gemini', {
      method: 'PUT',
      body: JSON.stringify({ key: 'short key' }),
    });
    expect(response.status).toBe(400);
  });
});

describe('request boundary', () => {
  it('refuses other origins, missing client header, non-loopback hosts and writes without an origin', async () => {
    const other = await fetch(`${base}/status`, {
      headers: { 'X-Project-HQ-Client': '1', Origin: 'https://evil.example' },
    });
    expect(other.status).toBe(403);
    const noHeader = await fetch(`${base}/status`);
    expect(noHeader.status).toBe(403);
    const preflight = await fetch(`${base}/credentials/gemini`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    // fetch() drops a custom Host header, so send this one with node:http.
    const rebinding = await new Promise<number>((resolve, reject) => {
      const url = new URL(`${base}/status`);
      const req = request(
        {
          host: url.hostname,
          port: url.port,
          path: url.pathname,
          headers: { 'X-Project-HQ-Client': '1', Host: 'evil.example' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(rebinding).toBe(403);
    const noOrigin = await fetch(`${base}/credentials/gemini`, {
      method: 'PUT',
      headers: { 'X-Project-HQ-Client': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: KEY }),
    });
    expect(noOrigin.status).toBe(403);
  });
});

describe('generate', () => {
  beforeEach(async () => {
    await app('/credentials/gemini', { method: 'PUT', body: JSON.stringify({ key: KEY }) });
  });

  it('adds the key upstream only, and validates the model name', async () => {
    reply = { status: 200, body: { candidates: [{ content: { parts: [{ text: 'Hi' }] } }] } };
    const response = await app('/gemini/generate', {
      method: 'POST',
      body: JSON.stringify({ model: 'models/some-model-1.0', request: { contents: [] } }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ response: reply.body });
    expect(upstream[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/some-model-1.0:generateContent',
    );
    expect(upstream[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(upstream[0]?.url).not.toContain(KEY);

    const bad = await app('/gemini/generate', {
      method: 'POST',
      body: JSON.stringify({ model: '../../admin', request: {} }),
    });
    expect(bad.status).toBe(400);
  });

  it('maps upstream failures and never leaks the key in errors', async () => {
    const cases: [number, string, number, string][] = [
      [400, `API key not valid. key=${KEY}`, 401, 'authentication'],
      [403, 'forbidden', 401, 'authentication'],
      [429, 'quota', 429, 'rate_limited'],
      [503, 'overloaded', 503, 'unavailable'],
      [400, `Invalid argument mentioning ${KEY}`, 400, 'invalid_request'],
    ];
    for (const [status, message, expected, kind] of cases) {
      reply = { status, body: { error: { message } } };
      const response = await app('/gemini/generate', {
        method: 'POST',
        body: JSON.stringify({ model: 'm', request: {} }),
      });
      const text = await response.text();
      expect(response.status).toBe(expected);
      expect(JSON.parse(text)).toMatchObject({ error: { kind } });
      expect(text).not.toContain(KEY);
    }
  });

  it('reports a missing credential without calling upstream', async () => {
    await app('/credentials/gemini', { method: 'DELETE' });
    const response = await app('/gemini/generate', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', request: {} }),
    });
    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({ error: { kind: 'missing_credential' } });
    expect(upstream).toHaveLength(0);
  });

  it('lists only models that support generateContent', async () => {
    reply = {
      status: 200,
      body: {
        models: [
          {
            name: 'models/chat-a',
            displayName: 'Chat A',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/embed-b',
            displayName: 'Embed B',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      },
    };
    expect(await (await app('/gemini/models')).json()).toEqual({
      models: [{ id: 'chat-a', label: 'Chat A' }],
    });
  });
});

describe('retry-after', () => {
  it('passes Gemini’s RetryInfo delay on to the app', async () => {
    await app('/credentials/gemini', { method: 'PUT', body: JSON.stringify({ key: KEY }) });
    reply = {
      status: 429,
      body: {
        error: {
          message: 'quota',
          details: [
            { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' },
            {
              violations: [
                { quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' },
              ],
            },
          ],
        },
      },
    };
    const response = await app('/gemini/generate', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', request: {} }),
    });
    expect(await response.json()).toMatchObject({
      error: { kind: 'rate_limited', retryAfterMs: 37_000 },
    });
  });
});

describe('model connections (Phase 2.2)', () => {
  const OAI_KEY = 'sk-test-connection-key-0123456789';
  const put = (id: string, body: unknown) =>
    app(`/connections/${id}`, { method: 'PUT', body: JSON.stringify(body) });

  it('stores a connection write-only, lists it without the key, and removes it', async () => {
    const saved = await put('openrouter', {
      label: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      key: OAI_KEY,
    });
    const text = await saved.text();
    expect(saved.status).toBe(200);
    expect(text).not.toContain(OAI_KEY);
    expect(JSON.parse(text)).toEqual({
      connections: [
        {
          id: 'openrouter',
          label: 'OpenRouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          hasKey: true,
        },
      ],
    });
    expect(await (await app('/status')).text()).not.toContain(OAI_KEY);
    await app('/connections/openrouter', { method: 'DELETE' });
    expect(await (await app('/status')).json()).toMatchObject({ connections: [] });
  });

  it('drops the key when the URL changes, so a key never follows a new host', async () => {
    await put('remote', { label: 'Remote', baseUrl: 'https://api.example.com/v1', key: OAI_KEY });
    const moved = await put('remote', { label: 'Remote', baseUrl: 'https://other.example.com/v1' });
    expect(await moved.json()).toMatchObject({ connections: [{ id: 'remote', hasKey: false }] });
  });

  it('accepts http only for this computer or the local network', async () => {
    expect(
      (await put('ollama', { label: 'Ollama', baseUrl: 'http://localhost:11434/v1' })).status,
    ).toBe(200);
    expect(
      (await put('lan', { label: 'LAN box', baseUrl: 'http://192.168.1.20:11434/v1' })).status,
    ).toBe(200);
    expect(
      (await put('plain', { label: 'Plain', baseUrl: 'http://api.example.com/v1' })).status,
    ).toBe(400);
    expect(
      (await put('creds', { label: 'Creds', baseUrl: 'https://user:pass@api.example.com/v1' }))
        .status,
    ).toBe(400);
  });

  it('forwards chat to that connection only, with its key as a Bearer token', async () => {
    await put('openai', { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', key: OAI_KEY });
    reply = { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'Hi' } }] } };
    const response = await app('/connections/openai/chat', {
      method: 'POST',
      body: JSON.stringify({ request: { model: 'some-model', messages: [] } }),
    });
    expect(response.status).toBe(200);
    expect(upstream.at(-1)?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(upstream.at(-1)?.headers.Authorization).toBe(`Bearer ${OAI_KEY}`);
    // No key: no Authorization header at all.
    await put('ollama', { label: 'Ollama', baseUrl: 'http://localhost:11434/v1' });
    await app('/connections/ollama/chat', {
      method: 'POST',
      body: JSON.stringify({ request: { model: 'qwen3:8b', messages: [] } }),
    });
    expect(upstream.at(-1)?.headers.Authorization).toBeUndefined();
  });

  it('maps failures without leaking the key, and lists models', async () => {
    await put('openai', { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', key: OAI_KEY });
    reply = { status: 401, body: { error: { message: `bad key ${OAI_KEY}` } } };
    const denied = await app('/connections/openai/chat', {
      method: 'POST',
      body: JSON.stringify({ request: { model: 'm', messages: [] } }),
    });
    const text = await denied.text();
    expect(JSON.parse(text)).toMatchObject({ error: { kind: 'authentication' } });
    expect(text).not.toContain(OAI_KEY);
    reply = { status: 200, body: { data: [{ id: 'gpt-x' }, { id: 'local-y' }] } };
    expect(await (await app('/connections/openai/models')).json()).toEqual({
      models: [
        { id: 'gpt-x', label: 'gpt-x' },
        { id: 'local-y', label: 'local-y' },
      ],
    });
  });
});

describe('scrub', () => {
  it('removes the key and key-like strings', () => {
    expect(scrub(`bad ${KEY} and AIzaOTHERxxxxxxxxxxxxxxxxxxxxx key=abc`, KEY)).not.toMatch(
      /AIza|abc/,
    );
  });
});
