import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileConnectionStore } from '../../server/connections.ts';
import { createFileCredentialStore } from '../../server/credentialStore.ts';
import { createProviderService } from '../../server/providerService.ts';
import { validatePlan } from '@/domain/rules/coordination';
import { createSeedWorkspace } from '@/domain/seed';
import { createGeminiProvider } from '@/providers/gemini';
import { createOpenAiCompatibleProvider } from '@/providers/openaiCompatible';
import { proposeAssignments } from '@/runtime/coordinator';
import type { ModelProvider } from '@/runtime/provider';

/*
 * LIVE check of the coordinator (Phase 2.7). Opt-in, at most two model calls
 * per target (the coordinator's own bound). Same targets syntax as the
 * benchmark: PROJECT_HQ_BENCH=1 PROJECT_HQ_BENCH_TARGETS="ollama|…|qwen2.5:3b,gemini|gemini-3.5-flash-lite"
 * PROJECT_HQ_BENCH_OUT=<dir> writes the raw exchanges and results.
 */

const enabled =
  process.env.PROJECT_HQ_BENCH === '1' && Boolean(process.env.PROJECT_HQ_BENCH_TARGETS);
const ORIGIN = 'http://localhost:5173';

describe.skipIf(!enabled)('live coordinator (opt-in)', () => {
  let server: Server;
  let endpoint = '';
  const out = process.env.PROJECT_HQ_BENCH_OUT ?? mkdtempSync(join(tmpdir(), 'phq-coord-'));
  const results: unknown[] = [];

  beforeAll(async () => {
    mkdirSync(out, { recursive: true });
    const handle = createProviderService({
      credentials: createFileCredentialStore({
        file: join(out, 'never-written.json'),
        envVars: { gemini: 'GEMINI_API_KEY' },
      }),
      connections: createFileConnectionStore(
        join(mkdtempSync(join(tmpdir(), 'phq-coord-conn-')), 'connections.json'),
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
    writeFileSync(join(out, 'coordinator-results.json'), `${JSON.stringify(results, null, 2)}\n`);
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  it(
    'drafts a valid plan from a real roster, within two calls',
    async () => {
      const state = createSeedWorkspace();
      const roster = Object.values(state.employees).map((employee) => ({
        employeeId: employee.id,
        name: employee.name,
        role: employee.role,
        department: state.departments[employee.departmentId]?.name ?? '',
        responsibilities: [],
        objective: '',
        workload: 'available',
        ready: true,
      }));
      for (const [index, spec] of (process.env.PROJECT_HQ_BENCH_TARGETS ?? '')
        .split(',')
        .entries()) {
        const parts = spec.trim().split('|');
        const exchanges: unknown[] = [];
        const record: typeof fetch = async (input, init) => {
          const response = await fetch(input, {
            ...init,
            headers: { ...(init?.headers as object), Origin: ORIGIN },
          });
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.includes('/chat') || url.includes('/generate')) {
            exchanges.push({
              request: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
              status: response.status,
              response: (await response
                .clone()
                .json()
                .catch(() => null)) as unknown,
            });
          }
          return response;
        };
        let provider: ModelProvider;
        let model: string;
        if (parts[0] === 'gemini') {
          model = parts[1] ?? '';
          provider = createGeminiProvider({ endpoint, fetch: record });
        } else {
          model = parts[2] ?? '';
          const connectionId = `coord-${String(index)}`;
          await record(`${endpoint}/connections/${connectionId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Project-HQ-Client': '1' },
            body: JSON.stringify({ label: 'Coordinator check', baseUrl: parts[1] ?? '' }),
          });
          provider = createOpenAiCompatibleProvider({
            connectionId,
            label: model,
            endpoint,
            fetch: record,
          });
        }
        const started = Date.now();
        const result = await proposeAssignments(
          provider,
          model,
          {
            objective: 'Prepare the launch strategy for our new product.',
            instructions: 'Keep it to the people needed.',
            project: { name: 'Product launch', description: 'Launch of the new product.' },
            roster,
            validate: (assignments) =>
              validatePlan(
                {
                  objective: 'x',
                  instructions: '',
                  projectId: null,
                  assignments: assignments.map((item) => ({
                    id: item.id,
                    title: item.title,
                    instructions: item.instructions ?? '',
                    employeeId: item.employeeId,
                    departmentId: state.employees[item.employeeId]?.departmentId ?? 'dept_unknown',
                    priority: item.priority ?? 'medium',
                    deadline: null,
                    dependsOn: item.dependsOn ?? [],
                    taskId: null,
                  })),
                },
                state,
              ).map((problem) => problem.message),
          },
          AbortSignal.timeout(180_000),
        );
        const entry = {
          target: spec,
          durationMs: Date.now() - started,
          calls: exchanges.length,
          result,
          exchanges,
        };
        results.push(entry);
        writeFileSync(
          join(out, `coordinator-${spec.replace(/[^\w.-]+/g, '_')}.json`),
          `${JSON.stringify(entry, null, 2)}\n`,
        );
        console.log(
          `[coordinator] ${spec}: ${result.ok ? `valid plan, ${String(result.assignments.length)} assignments` : `refused: ${result.reason}`} in ${String(result.attempts)} call(s)`,
        );
        expect(exchanges.length).toBeLessThanOrEqual(2);
      }
    },
    30 * 60_000,
  );
});
