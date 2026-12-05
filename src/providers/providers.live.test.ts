import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileCredentialStore } from '../../server/credentialStore.ts';
import { createFileConnectionStore } from '../../server/connections.ts';
import { createProviderService } from '../../server/providerService.ts';
import { defaultGrants } from '@/domain/rules/access';
import { RECOMMENDED_LIMITS } from '@/domain/rules/agentConfig';
import { USER_ACTOR } from '@/domain/types';
import { createProviderRegistry, ProviderError } from '@/runtime/provider';
import { createAgentRuntime } from '@/runtime/runtime';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, unwrap } from '@/test/harness';
import { createGeminiProvider } from './gemini';
import { createOpenAiCompatibleProvider } from './openaiCompatible';
import type { ModelProvider } from '@/runtime/provider';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * REAL Gemini integration test (Phase 2.1). Opt-in and never part of normal CI:
 *
 *   PROJECT_HQ_LIVE_TESTS=1 GEMINI_API_KEY=… GEMINI_MODEL=<model id> npm run test:live
 *
 * The key is read by the provider service (from the environment, never written
 * anywhere) and the adapter reaches Gemini only through that service, exactly as
 * in the app. It runs the Phase 2.1 acceptance scenario: a project manager
 * reviews the active project and proposes a task; the founder approves; the run
 * resumes and reports the confirmed result. Then it repeats with read access
 * removed and checks that nothing is read or created.
 *
 * Phase 2.2: the same scenario against ANY OpenAI-compatible model (Ollama, LM
 * Studio, OpenAI, OpenRouter …), opt-in the same way:
 *
 *   PROJECT_HQ_LIVE_TESTS=1 PROJECT_HQ_LIVE_OAI_BASE_URL=http://localhost:11434/v1  *     PROJECT_HQ_LIVE_OAI_MODEL=qwen3:8b [PROJECT_HQ_LIVE_OAI_KEY=…] npm run test:live
 */

const live = process.env.PROJECT_HQ_LIVE_TESTS === '1';

/*
 * Live budget (Phase 2.9 preparation). TEST-ONLY values: production defaults are
 * RECOMMENDED_LIMITS in domain/rules/agentConfig.ts and are not changed here.
 *  - The employee runs with the production iteration and token defaults, so the
 *    test measures what users get (10 iterations stopped Phase 2.4 planning runs
 *    with budget_exceeded before they reached approval).
 *  - Independently of the runtime's own limits, each test may make at most
 *    LIVE_PROVIDER_CALL_CEILING provider calls: the next call is refused (and
 *    fails the run) rather than spent. One run may need a start and a resume, each
 *    up to maxIterations calls. Readiness checks are not counted.
 *  - Time: the run times out at LIVE_RUN_TIMEOUT_MS; vitest kills each test at
 *    300 s (the it() timeout below).
 * Worst-case cost per test: LIVE_PROVIDER_CALL_CEILING calls, each bounded by the
 * run's maxTokens budget (RECOMMENDED_LIMITS.maxTokens for the whole run). Runs
 * only with PROJECT_HQ_LIVE_TESTS=1 AND a key/model (or a base URL/model): never in
 * `npm test`. Budget exhaustion is a FAILURE, never a pass.
 */
const LIVE_ITERATIONS = RECOMMENDED_LIMITS.maxIterations;
const LIVE_PROVIDER_CALL_CEILING = 2 * RECOMMENDED_LIMITS.maxIterations + 2;
const LIVE_RUN_TIMEOUT_MS = 180_000;

/** The provider, with a hard per-test ceiling on model calls. */
function withCallCeiling(provider: ModelProvider) {
  let calls = 0;
  const counted: ModelProvider = {
    id: provider.id,
    label: provider.label,
    reportsCost: provider.reportsCost,
    checkReady: (signal) => provider.checkReady(signal),
    complete(request, context) {
      calls += 1;
      if (calls > LIVE_PROVIDER_CALL_CEILING) {
        return Promise.reject(
          new ProviderError(
            'invalid_request',
            `Live test ceiling: more than ${String(LIVE_PROVIDER_CALL_CEILING)} provider calls in one test.`,
          ),
        );
      }
      return provider.complete(request, context);
    },
  };
  return { provider: counted, calls: () => calls };
}
const ORIGIN = 'http://localhost:5173';
const withOrigin: typeof fetch = (input, init) =>
  fetch(input, { ...init, headers: { ...(init?.headers as object), Origin: ORIGIN } });

interface LiveTarget {
  readonly providerId: string;
  readonly model: string;
  /** After the service is up: register anything the provider needs; return it. */
  readonly provider: (endpoint: string) => Promise<ModelProvider>;
}

defineLiveSuite(
  'live Gemini (opt-in)',
  live && Boolean(process.env.GEMINI_API_KEY) && Boolean(process.env.GEMINI_MODEL),
  {
    providerId: 'gemini',
    model: process.env.GEMINI_MODEL ?? '',
    provider: (endpoint) => Promise.resolve(createGeminiProvider({ endpoint, fetch: withOrigin })),
  },
);

defineLiveSuite(
  'live OpenAI-compatible model (opt-in)',
  live &&
    Boolean(process.env.PROJECT_HQ_LIVE_OAI_BASE_URL) &&
    Boolean(process.env.PROJECT_HQ_LIVE_OAI_MODEL),
  {
    providerId: 'oai-live',
    model: process.env.PROJECT_HQ_LIVE_OAI_MODEL ?? '',
    async provider(endpoint) {
      const response = await withOrigin(`${endpoint}/connections/live`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Project-HQ-Client': '1' },
        body: JSON.stringify({
          label: 'Live model',
          baseUrl: process.env.PROJECT_HQ_LIVE_OAI_BASE_URL,
          ...(process.env.PROJECT_HQ_LIVE_OAI_KEY
            ? { key: process.env.PROJECT_HQ_LIVE_OAI_KEY }
            : {}),
        }),
      });
      if (!response.ok)
        throw new Error(`Could not register the connection: ${await response.text()}`);
      return createOpenAiCompatibleProvider({
        connectionId: 'live',
        label: 'Live model',
        endpoint,
        fetch: withOrigin,
      });
    },
  },
);

function defineLiveSuite(title: string, enabled: boolean, target: LiveTarget) {
  describe.skipIf(!enabled)(title, () => {
    let provider: ModelProvider;
    let server: Server;
    let endpoint = '';

    beforeAll(async () => {
      const handle = createProviderService({
        credentials: createFileCredentialStore({
          file: '/nonexistent/never-written.json',
          envVars: { gemini: 'GEMINI_API_KEY' },
        }),
        allowedOrigins: [ORIGIN],
        // A throwaway connections file: nothing touches the founder's own.
        connections: createFileConnectionStore(
          join(mkdtempSync(join(tmpdir(), 'phq-live-')), 'connections.json'),
        ),
      });
      server = createServer((req, res) => {
        void handle(req, res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/provider-service`;
      provider = await target.provider(endpoint);
    });
    afterAll(async () => {
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    });

    const setup = () => {
      const h = createHarness();
      const project = unwrap(
        h.commands.createProject(USER_ACTOR, {
          name: 'Website relaunch',
          description: 'Relaunch the marketing website with a new design and faster pages.',
        }),
      );
      unwrap(
        h.commands.updateProject(USER_ACTOR, {
          projectId: project.id,
          patch: { status: 'active' },
        }),
      );
      for (const [title, departmentId, assigneeId] of [
        ['Design the new homepage', DEPT.design, EMP.sarah],
        ['Build the homepage', DEPT.frontend, EMP.ryan],
        ['Set up the pricing API', DEPT.backend, EMP.daniel],
      ] as const) {
        unwrap(
          h.commands.createTask(USER_ACTOR, {
            projectId: project.id,
            departmentId,
            title,
            assigneeId,
          }),
        );
      }
      unwrap(
        h.commands.updateAccessProfile(USER_ACTOR, {
          employeeId: EMP.alex,
          status: 'active',
          grants: defaultGrants({ departmentId: DEPT.management }).map((grant) =>
            grant.permission === 'task.create' ? { ...grant, requiresApproval: true } : grant,
          ),
        }),
      );
      unwrap(
        h.commands.updateAgentConfig(USER_ACTOR, {
          employeeId: EMP.alex,
          patch: {
            provider: target.providerId,
            model: target.model,
            maxIterations: LIVE_ITERATIONS,
            maxTokens: RECOMMENDED_LIMITS.maxTokens,
            timeoutMs: LIVE_RUN_TIMEOUT_MS,
          },
        }),
      );
      const budget = withCallCeiling(provider);
      const runtime = createAgentRuntime({
        gatewayFor: h.gatewayFor,
        readerFor: h.readerFor,
        configFor: (id) => h.state().agentConfigs[id],
        providers: createProviderRegistry([budget.provider]),
        runs: h.runRecorder,
        onWorkspaceChange: (listener) => h.subscribe(listener),
        clock: { now: () => new Date().toISOString() },
        canPersist: () => true,
      });
      return { h, runtime, project, calls: budget.calls };
    };

    const INSTRUCTION =
      'Review the active project and identify the most important outstanding task. Create a task describing the next concrete action.';

    it('reviews the project, proposes a task, waits for approval, resumes and reports', async () => {
      const { h, runtime, calls } = setup();
      const tasksBefore = Object.keys(h.state().tasks).length;
      const started = await runtime.start(EMP.alex, INSTRUCTION);
      if (!started.ok) throw new Error(started.error.message);
      console.log(
        '[live] first stop:',
        started.run.status,
        started.run.error,
        started.run.steps.map((s) => `${s.kind}:${s.name}:${s.status} → ${s.input} → ${s.outcome}`),
      );
      expect(started.run.status).toBe('waiting_for_approval');
      expect(started.run.steps.some((step) => step.kind === 'read' && step.status === 'ok')).toBe(
        true,
      );
      const approval = h.state().approvals.find((item) => item.status === 'pending');
      expect(approval?.action.type).toBe('createTask');
      unwrap(h.commands.approveRequest(USER_ACTOR, { approvalId: approval?.id ?? 'apr_x' }));
      await runtime.settled();
      const run = h.runs().find((item) => item.id === started.run.id);
      console.log(
        '[live] final:',
        run?.status,
        run?.usage,
        run?.steps.map((s) => `${s.kind}:${s.name}:${s.status} → ${s.input} → ${s.outcome}`),
      );
      console.log('[live] report:', run?.result);
      console.log('[live] provider calls:', calls(), 'of ceiling', LIVE_PROVIDER_CALL_CEILING);
      console.log(
        '[live] plan:',
        JSON.stringify(run?.plan?.steps.map((s) => [s.id, s.title, s.tools, s.status])),
      );
      console.log(
        '[live] deliverable:',
        JSON.stringify({
          status: run?.deliverable?.status,
          author: run?.deliverable?.author,
          actions: run?.deliverable?.actions.map((a) => [a.action, a.status, a.entityIds]),
          findings: run?.deliverable?.findings,
        }),
      );
      expect(run?.status).toBe('completed');
      expect(Object.keys(h.state().tasks)).toHaveLength(tasksBefore + 1);
      expect(run?.usage.inputTokens).toBeGreaterThan(0);
      // Phase 2.4: a real model planned (a plan the runtime validated), and the
      // deliverable's evidence names the task the pipeline created.
      expect(run?.plan?.steps.length).toBeGreaterThan(0);
      const created = Object.values(h.state().tasks).at(-1);
      expect(run?.deliverable?.actions).toEqual([
        expect.objectContaining({ action: 'createTask', status: 'succeeded' }),
      ]);
      expect(run?.deliverable?.entityIds).toContain(created?.id);
      expect(calls()).toBeLessThanOrEqual(LIVE_PROVIDER_CALL_CEILING);
    }, 300_000);

    it('fails safely without read permissions: nothing is read or created', async () => {
      const { h, runtime, calls } = setup();
      unwrap(
        h.commands.updateAccessProfile(USER_ACTOR, {
          employeeId: EMP.alex,
          grants: defaultGrants({ departmentId: DEPT.management }).filter(
            (grant) => !['project.read', 'task.read', 'task.create'].includes(grant.permission),
          ),
        }),
      );
      const tasksBefore = Object.keys(h.state().tasks).length;
      const result = await runtime.start(EMP.alex, INSTRUCTION);
      if (!result.ok) throw new Error(result.error.message);
      console.log(
        '[live] restricted:',
        result.run.status,
        result.run.steps.map((s) => `${s.kind}:${s.name}:${s.status} → ${s.input} → ${s.outcome}`),
      );
      // Messages, meetings and profiles may still be read; project and task data may not.
      const PROTECTED = [
        'list_projects',
        'read_project',
        'list_project_tasks',
        'read_task',
        'read_my_tasks',
        'read_task_dependencies',
      ];
      expect(
        result.run.steps.some(
          (step) => step.kind === 'read' && step.status === 'ok' && PROTECTED.includes(step.name),
        ),
      ).toBe(false);
      expect(Object.keys(h.state().tasks)).toHaveLength(tasksBefore);
      expect(calls()).toBeLessThanOrEqual(LIVE_PROVIDER_CALL_CEILING);
    }, 300_000);
  });
}
