import { validationError, type DomainResult } from '../errors';
import { err, ok } from '../result';
import { AGENT_CONFIG_LIMITS, AGENT_CONFIG_VERSION, type AgentConfig } from '../types/agentConfig';
import type { Employee } from '../types/employee';

/**
 * Recommended per-run limits (Phase 2.6), from the Phase 2.5 evidence: the
 * successful Gemini controlled-task-creation run (docs/evaluation/phase-2.5/
 * gemini-3.5-flash-lite-s2) used 19 model turns, 94,242 tokens and 110 s,
 * including three provider retries. The old defaults (8 turns, 50,000 tokens,
 * 2 min) would each have stopped that run before it finished.
 *  - turns 24: the 19 observed plus ~25% headroom (a re-ask after an empty reply
 *    is a turn). The 40-tool-call policy stays the hard cap on actions.
 *  - tokens 200,000: every turn resends the conversation, so tokens grow faster
 *    than turns; at 24 turns the same run projects to ~150,000.
 *  - time 5 min: 110 s observed; one provider's full retry ladder adds ~70 s.
 * Unlimited is never a default; the founder can lower or raise each, within
 * AGENT_CONFIG_LIMITS.
 */
export const RECOMMENDED_LIMITS = {
  maxIterations: 24,
  maxTokens: 200_000,
  timeoutMs: 5 * 60_000,
} as const;

/**
 * Phase 2.7: open assignments before the founder is warned. The runtime runs one
 * assignment at a time per employee, so a third open assignment already waits
 * behind two others; beyond that, work sits rather than progresses.
 */
export const DEFAULT_MAX_OPEN_ASSIGNMENTS = 3;

/** Not configured: no provider, recommended limits. Nothing can run until a provider is set. */
export function defaultAgentConfig(employee: Pick<Employee, 'id'>, now: string): AgentConfig {
  return {
    employeeId: employee.id,
    configVersion: AGENT_CONFIG_VERSION,
    provider: null,
    model: '',
    systemInstructions: '',
    objective: '',
    responsibilities: [],
    workingStyle: '',
    maxOpenAssignments: DEFAULT_MAX_OPEN_ASSIGNMENTS,
    timeoutMs: RECOMMENDED_LIMITS.timeoutMs,
    maxIterations: RECOMMENDED_LIMITS.maxIterations,
    maxTokens: RECOMMENDED_LIMITS.maxTokens,
    maxCostUsd: null,
    updatedAt: now,
  };
}

/**
 * Limits below the recommended values (Phase 2.6). Existing configurations are
 * never raised silently: the founder sees which limit may cut work short and
 * chooses.
 */
export function limitsBelowRecommended(
  config: Pick<AgentConfig, 'maxIterations' | 'maxTokens' | 'timeoutMs'>,
): ('maxIterations' | 'maxTokens' | 'timeoutMs')[] {
  return (['maxIterations', 'maxTokens', 'timeoutMs'] as const).filter(
    (field) => config[field] < RECOMMENDED_LIMITS[field],
  );
}

/** The editable part of a configuration. Anything else (e.g. a key) is refused. */
export type AgentConfigPatch = Partial<
  Pick<
    AgentConfig,
    | 'provider'
    | 'model'
    | 'systemInstructions'
    | 'objective'
    | 'responsibilities'
    | 'workingStyle'
    | 'maxOpenAssignments'
    | 'timeoutMs'
    | 'maxIterations'
    | 'maxTokens'
    | 'maxCostUsd'
  >
>;

const EDITABLE = new Set<string>([
  'provider',
  'model',
  'systemInstructions',
  'objective',
  'responsibilities',
  'workingStyle',
  'maxOpenAssignments',
  'timeoutMs',
  'maxIterations',
  'maxTokens',
  'maxCostUsd',
]);

/** Field names that look like credentials: refused loudly rather than silently dropped. */
const SECRET_LIKE = /key|secret|token$|password|credential|auth/i;

const PROVIDER_ID = /^[a-z][a-z0-9-]*$/;

function whole(
  field: string,
  value: unknown,
  limits: { min: number; max: number },
): DomainResult<number> {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < limits.min ||
    value > limits.max
  ) {
    return err(
      validationError(
        field,
        `${field} must be a whole number from ${String(limits.min)} to ${String(limits.max)}.`,
      ),
    );
  }
  return ok(value);
}

/**
 * Applies a patch to a configuration, validating every field. Unknown fields are
 * refused, and credential-like ones with a clear message: keys live outside the
 * workspace.
 */
export function applyAgentConfigPatch(
  current: AgentConfig,
  patch: unknown,
): DomainResult<AgentConfig> {
  if (typeof patch !== 'object' || patch === null) {
    return err(validationError('patch', 'The configuration change must be an object.'));
  }
  for (const key of Object.keys(patch)) {
    if (EDITABLE.has(key)) continue;
    if (SECRET_LIKE.test(key)) {
      return err(
        validationError(
          key,
          'Credentials are never stored in the workspace. Provide API keys through the credential store, not the configuration.',
        ),
      );
    }
    return err(validationError(key, `"${key}" is not part of an agent configuration.`));
  }
  const input = patch as Record<string, unknown>;
  const next = { ...current } as { -readonly [K in keyof AgentConfig]: AgentConfig[K] };
  const L = AGENT_CONFIG_LIMITS;

  if ('provider' in input) {
    const provider = input.provider;
    if (
      provider !== null &&
      (typeof provider !== 'string' || provider.length > L.provider || !PROVIDER_ID.test(provider))
    ) {
      return err(
        validationError('provider', 'Provider must be a provider ID like "my-provider", or none.'),
      );
    }
    next.provider = provider;
  }
  if ('model' in input) {
    if (typeof input.model !== 'string' || input.model.trim().length > L.model) {
      return err(
        validationError('model', `Model must be text of at most ${String(L.model)} characters.`),
      );
    }
    next.model = input.model.trim();
  }
  if ('systemInstructions' in input) {
    if (
      typeof input.systemInstructions !== 'string' ||
      input.systemInstructions.length > L.systemInstructions
    ) {
      return err(
        validationError(
          'systemInstructions',
          `Instructions must be at most ${String(L.systemInstructions)} characters.`,
        ),
      );
    }
    next.systemInstructions = input.systemInstructions.trim();
  }
  for (const field of ['objective', 'workingStyle'] as const) {
    if (field in input) {
      const value = input[field];
      if (typeof value !== 'string' || value.trim().length > L[field]) {
        return err(
          validationError(
            field,
            `${field === 'objective' ? 'The objective' : 'Working style'} must be at most ${String(L[field])} characters.`,
          ),
        );
      }
      next[field] = value.trim();
    }
  }
  if ('responsibilities' in input) {
    const items = input.responsibilities;
    if (
      !Array.isArray(items) ||
      items.length > L.responsibilities.items ||
      !items.every(
        (item) => typeof item === 'string' && item.trim().length <= L.responsibilities.item,
      )
    ) {
      return err(
        validationError(
          'responsibilities',
          `At most ${String(L.responsibilities.items)} responsibilities of up to ${String(L.responsibilities.item)} characters each.`,
        ),
      );
    }
    next.responsibilities = (items as string[]).map((item) => item.trim()).filter(Boolean);
  }
  for (const field of ['timeoutMs', 'maxIterations', 'maxTokens', 'maxOpenAssignments'] as const) {
    if (field in input) {
      const value = whole(field, input[field], L[field]);
      if (!value.ok) return value;
      next[field] = value.value;
    }
  }
  if ('maxCostUsd' in input) {
    const cost = input.maxCostUsd;
    if (
      cost !== null &&
      (typeof cost !== 'number' ||
        !Number.isFinite(cost) ||
        cost < L.maxCostUsd.min ||
        cost > L.maxCostUsd.max)
    ) {
      return err(
        validationError(
          'maxCostUsd',
          `Cost budget must be from 0 to ${String(L.maxCostUsd.max)} dollars, or none.`,
        ),
      );
    }
    next.maxCostUsd = cost;
  }
  if (next.provider !== null && next.model === '') {
    return err(validationError('model', 'Choose a model for the provider.'));
  }
  return ok(next);
}

/** Integrity check for stored configurations (loading and import). */
export function validateAgentConfig(config: AgentConfig): DomainResult<AgentConfig> {
  if (config.configVersion !== AGENT_CONFIG_VERSION) {
    return err(
      validationError(
        'agentConfigs',
        `Unknown agent configuration version ${String(config.configVersion)}.`,
      ),
    );
  }
  const editable: AgentConfigPatch = {
    provider: config.provider,
    model: config.model,
    systemInstructions: config.systemInstructions,
    objective: config.objective,
    responsibilities: config.responsibilities,
    workingStyle: config.workingStyle,
    maxOpenAssignments: config.maxOpenAssignments,
    timeoutMs: config.timeoutMs,
    maxIterations: config.maxIterations,
    maxTokens: config.maxTokens,
    maxCostUsd: config.maxCostUsd,
  };
  return applyAgentConfigPatch(config, editable);
}

/** Whether the configuration names a provider and model, i.e. could run. */
export function isConfigured(config: AgentConfig | undefined): boolean {
  return config !== undefined && config.provider !== null && config.model !== '';
}
