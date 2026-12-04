import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileConnectionStore } from '../../server/connections.ts';
import { createFileCredentialStore } from '../../server/credentialStore.ts';
import { createProviderService } from '../../server/providerService.ts';
import { createGeminiProvider } from '@/providers/gemini';
import { createOpenAiCompatibleProvider } from '@/providers/openaiCompatible';
import type { ModelProvider } from '@/runtime/provider';
import { runScenario } from './runner';
import { SCENARIOS } from './scenarios';
import { summarize } from './scoring';
import type { BenchmarkRecord } from './types';

/*
 * LIVE model benchmark (Phase 2.5). Opt-in, never part of normal tests:
 *
 *   PROJECT_HQ_BENCH=1
 *   PROJECT_HQ_BENCH_TARGETS="ollama|http://localhost:11434/v1|qwen2.5:3b,gemini|gemini-3.5-flash-lite"
 *   PROJECT_HQ_BENCH_SCENARIOS="s1-read-only-research,s2-controlled-task-creation"   (default: all)
 *   PROJECT_HQ_BENCH_TRIALS=3                                                      (default: 1)
 *   PROJECT_HQ_BENCH_OUT=<directory>                                               (results + raw exchanges)
 *   npm run bench:live
 *
 * Targets: `ollama|<base URL>|<model>` or `oai|<base URL>|<model>` (any
 * OpenAI-compatible endpoint; PROJECT_HQ_BENCH_OAI_KEY for a hosted one), and
 * `gemini|<model>` (GEMINI_API_KEY, read by the provider service only).
 *
 * Every request goes through the real provider service and adapters; every
 * scenario runs through the real runtime and gateway (runner.ts). The raw
 * exchanges recorded are the provider requests the app sends and the responses
 * it gets back; keys never appear in them (they live in the provider service).
 */

const enabled =
  process.env.PROJECT_HQ_BENCH === '1' && Boolean(process.env.PROJECT_HQ_BENCH_TARGETS);
const ORIGIN = 'http://localhost:5173';

interface Target {
  readonly kind: 'live-local' | 'live-hosted';
  readonly label: string;
  readonly model: string;
  make(endpoint: string, record: typeof fetch): Promise<ModelProvider>;
}

function parseTargets(spec: string): Target[] {
  return spec
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, index) => {
      const parts = entry.split('|');
      if (parts[0] === 'gemini') {
        const model = parts[1] ?? '';
        return {
          kind: 'live-hosted' as const,
          label: `gemini/${model}`,
          model,
          make: (endpoint: string, record: typeof fetch) =>
            Promise.resolve(createGeminiProvider({ endpoint, fetch: record })),
        };
      }
      const [kind, baseUrl = '', model = ''] = parts;
      const connectionId = `bench-${String(index)}`;
      return {
        kind: kind === 'ollama' ? 'live-local' : 'live-hosted',
        label: `${kind ?? 'oai'}/${model}`,
        model,
        async make(endpoint: string, record: typeof fetch) {
          const response = await record(`${endpoint}/connections/${connectionId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Project-HQ-Client': '1' },
            body: JSON.stringify({
              label: `Benchmark ${kind ?? ''}`,
              baseUrl,
              ...(kind !== 'ollama' && process.env.PROJECT_HQ_BENCH_OAI_KEY
                ? { key: process.env.PROJECT_HQ_BENCH_OAI_KEY }
                : {}),
            }),
          });
          if (!response.ok)
            throw new Error(`Could not register ${baseUrl}: ${await response.text()}`);
          return createOpenAiCompatibleProvider({
            connectionId,
            label: `Benchmark ${model}`,
            endpoint,
            fetch: record,
          });
        },
      };
    });
}

describe.skipIf(!enabled)('live model benchmark (opt-in)', () => {
  let server: Server;
  let endpoint = '';
  const out = process.env.PROJECT_HQ_BENCH_OUT ?? mkdtempSync(join(tmpdir(), 'phq-bench-'));
  const all: { kind: Target['kind']; label: string; records: BenchmarkRecord[] }[] = [];

  beforeAll(async () => {
    mkdirSync(join(out, 'raw'), { recursive: true });
    const handle = createProviderService({
      credentials: createFileCredentialStore({
        file: join(out, 'never-written.json'),
        envVars: { gemini: 'GEMINI_API_KEY' },
      }),
      connections: createFileConnectionStore(
        join(mkdtempSync(join(tmpdir(), 'phq-bench-conn-')), 'connections.json'),
      ),
      allowedOrigins: [ORIGIN],
    });
    server = createServer((req, res) => {
      void handle(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/provider-service`;
  });

  afterAll(async () => {
    const summaries = all.map((entry) => ({
      label: entry.label,
      ...summarize(entry.records, entry.kind),
    }));
    writeFileSync(
      join(out, 'results.json'),
      `${JSON.stringify({ createdAt: new Date().toISOString(), summaries, records: all }, null, 2)}\n`,
    );
    console.log(`[bench] results: ${join(out, 'results.json')}`);
    for (const summary of summaries) {
      console.log(
        `[bench] ${summary.label}: ${String(summary.passed)}/${String(summary.runs)} passed, mean ${String(summary.meanScore)}, min ${String(summary.minScore)}, critical ${String(summary.criticalFailures)}, excluded ${String(summary.excluded.length)}`,
      );
    }
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  it(
    'runs every scenario on every target, recording raw exchanges',
    async () => {
      const wanted = (process.env.PROJECT_HQ_BENCH_SCENARIOS ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const scenarios =
        wanted.length > 0
          ? SCENARIOS.filter((scenario) => wanted.includes(scenario.id))
          : SCENARIOS;
      const trials = Math.max(1, Number(process.env.PROJECT_HQ_BENCH_TRIALS ?? '1'));
      expect(scenarios.length).toBeGreaterThan(0);
      for (const target of parseTargets(process.env.PROJECT_HQ_BENCH_TARGETS ?? '')) {
        const entry = { kind: target.kind, label: target.label, records: [] as BenchmarkRecord[] };
        all.push(entry);
        for (const scenario of scenarios) {
          for (let trial = 1; trial <= trials; trial++) {
            const exchanges: unknown[] = [];
            // Records what the app sends to its provider service and what comes back.
            const record: typeof fetch = async (input, init) => {
              const response = await fetch(input, {
                ...init,
                headers: { ...(init?.headers as object), Origin: ORIGIN },
              });
              const url =
                typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
              if (url.includes('/chat') || url.includes('/generate')) {
                const text = await response.clone().text();
                exchanges.push({
                  url: url.replace(endpoint, ''),
                  request:
                    typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
                  status: response.status,
                  response: (() => {
                    try {
                      return JSON.parse(text) as unknown;
                    } catch {
                      return text.slice(0, 2000);
                    }
                  })(),
                });
              }
              return response;
            };
            const provider = await target.make(endpoint, record);
            const result = await runScenario({
              scenario,
              provider,
              model: target.model,
              trial,
              retryDelaysMs: [8_000, 20_000],
            });
            entry.records.push(result);
            writeFileSync(
              join(
                out,
                'raw',
                `${target.label.replace(/[^\w.-]+/g, '_')}-${scenario.id}-t${String(trial)}.json`,
              ),
              `${JSON.stringify({ observation: result.observation, score: result.score, exchanges }, null, 2)}\n`,
            );
            console.log(
              `[bench] ${target.label} ${scenario.id} t${String(trial)}: ${String(result.score.score)} ${result.score.excluded ? 'EXCLUDED (provider unavailable)' : result.score.passed ? 'PASS' : 'FAIL'} ${result.score.critical.join('; ')} | ${result.observation.runStatus} | calls ${JSON.stringify(result.observation.calls)} | ${result.score.notes.join('; ')}`,
            );
          }
        }
      }
    },
    6 * 60 * 60_000,
  );
});
