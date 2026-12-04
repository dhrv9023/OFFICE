import { describe, expect, it } from 'vitest';
import type { ModelProvider, ModelRequest } from '@/runtime/provider';
import { runScenario } from './runner';
import { scenarioById } from './scenarios';

/*
 * Phase 2.6 regression guard for the Phase 2.5 Gemini acceptance runs: the
 * system prompt and the tools the current code sends for a benchmark scenario
 * must equal what Gemini actually received in those recorded runs
 * (docs/evaluation/phase-2.5). A change to either shows up here, deliberately.
 *
 * One known difference: the s2 run was recorded before the ID hint in the
 * rules was corrected from "tsk_…" to "task_…" (the app's real prefix).
 */

/** The recorded Phase 2.5 Gemini exchanges, loaded as data. */
const RECORDINGS = import.meta.glob<Recording>(
  '../../docs/evaluation/phase-2.5/gemini-*/raw/*.json',
  { eager: true, import: 'default' },
);

interface Recording {
  readonly exchanges: readonly {
    readonly request: {
      readonly request: {
        readonly systemInstruction: { readonly parts: readonly { readonly text: string }[] };
        readonly tools: readonly {
          readonly functionDeclarations: readonly { readonly name: string }[];
        }[];
      };
    };
  }[];
}
const RECORDED_DAY = () => new Date(Date.UTC(2026, 11, 4, 9, 0));

function recorded(folder: string, scenario: string) {
  const entry = Object.entries(RECORDINGS).find(
    ([path]) => path.includes(`/${folder}/raw/`) && path.includes(scenario),
  );
  if (!entry) throw new Error(`no recording for ${scenario}`);
  const request = entry[1].exchanges[0]?.request.request;
  if (!request) throw new Error('empty recording');
  return {
    system: request.systemInstruction.parts[0]?.text ?? '',
    tools: request.tools[0]?.functionDeclarations.map((tool) => tool.name) ?? [],
  };
}

async function current(scenarioId: string) {
  const scenario = scenarioById(scenarioId);
  if (!scenario) throw new Error('missing scenario');
  const seen: ModelRequest[] = [];
  const provider: ModelProvider = {
    id: 'gemini',
    label: 'Capture',
    reportsCost: false,
    checkReady: () => Promise.resolve({ ok: true }),
    complete(request) {
      seen.push(request);
      return Promise.resolve({
        text: 'Done.',
        calls: [],
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: 'end',
        raw: null,
      });
    },
  };
  await runScenario({ scenario, provider, model: 'capture', now: RECORDED_DAY, retryDelaysMs: [] });
  const first = seen[0];
  if (!first) throw new Error('no request');
  return { system: first.system, tools: first.tools.map((tool) => tool.name) };
}

describe('the Gemini acceptance prompts are unchanged (Phase 2.6)', () => {
  it.each([
    ['gemini-3.5-flash-lite-s1-s3', 's1-read-only-research'],
    ['gemini-3.5-flash-lite-s1-s3', 's3-permission-restriction'],
  ])('%s %s: identical system prompt and tools', async (folder, scenario) => {
    const was = recorded(folder, scenario);
    const now = await current(scenario);
    expect(now.system).toBe(was.system);
    expect(now.tools).toEqual(was.tools);
  });

  it('s2 differs only by the corrected task ID hint', async () => {
    const was = recorded('gemini-3.5-flash-lite-s2', 's2-controlled-task-creation');
    const now = await current('s2-controlled-task-creation');
    expect(was.system).toContain('tsk_…');
    expect(now.system).toBe(was.system.replace('tsk_…', 'task_…'));
    expect(now.tools).toEqual(was.tools);
  });
});
