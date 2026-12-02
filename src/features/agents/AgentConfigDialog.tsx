import { ListRestart, PlugZap } from 'lucide-react';
import { useId, useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { commands } from '@/commands';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input, Select, Textarea } from '@/components/Field';
import { toast } from '@/components/toast/toastStore';
import type { DomainError } from '@/domain/errors';
import type { EmployeeId } from '@/domain/ids';
import { AGENT_CONFIG_LIMITS, USER_ACTOR } from '@/domain/types';
import { providerService } from '@/services/providerService';
import { useWorkspace } from '@/stores/workspace';
import { useProviders, usesGeminiKey } from './useProviders';
import { useProviderStatus } from './useProviderStatus';

/**
 * How one AI employee runs: provider, model, standing instructions and limits.
 * Founder only; every rule lives in `updateAgentConfig` (this form only collects
 * values). No credential is entered here: keys belong to the provider service.
 */
export function AgentConfigDialog({
  employeeId,
  onClose,
}: {
  employeeId: EmployeeId | null;
  onClose: () => void;
}) {
  return employeeId ? (
    <ConfigForm key={employeeId} employeeId={employeeId} onClose={onClose} />
  ) : null;
}

function ConfigForm({ employeeId, onClose }: { employeeId: EmployeeId; onClose: () => void }) {
  const employee = useWorkspace((state) => state.employees[employeeId]);
  const config = useWorkspace((state) => state.agentConfigs[employeeId]);
  const { state: service } = useProviderStatus();
  const registry = useProviders();
  const [provider, setProvider] = useState(config?.provider ?? '');
  const [model, setModel] = useState(config?.model ?? '');
  const [instructions, setInstructions] = useState(config?.systemInstructions ?? '');
  const [timeout, setTimeoutSeconds] = useState(
    String(Math.round((config?.timeoutMs ?? 120_000) / 1000)),
  );
  const [iterations, setIterations] = useState(String(config?.maxIterations ?? 8));
  const [tokens, setTokens] = useState(String(config?.maxTokens ?? 50_000));
  const [cost, setCost] = useState(
    config?.maxCostUsd === null || !config ? '' : String(config.maxCostUsd),
  );
  const [models, setModels] = useState<readonly { id: string; label: string }[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<DomainError | null>(null);
  const formId = useId();
  const listId = useId();
  if (!employee || !config) return null;

  const selected = provider ? registry.get(provider) : undefined;
  const fieldError = (field: string) =>
    error?.code === 'validation' && error.field === field ? error.message : undefined;

  const loadModels = async () => {
    setLoadingModels(true);
    const result = await providerService.listProviderModels(provider);
    setLoadingModels(false);
    if (result.ok) {
      setModels(result.value);
      if (result.value.length === 0)
        toast.error('No models found', 'The key has no models that can generate content.');
    } else toast.error('Could not load models', result.message);
  };
  const test = async () => {
    setTesting(true);
    const result = await providerService.testProvider(provider);
    setTesting(false);
    if (result.ok) toast.success(`Connected to ${selected?.label ?? provider}`);
    else toast.error('Connection failed', result.message);
  };

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    const number = (value: string) => (value.trim() === '' ? Number.NaN : Number(value));
    const result = commands.updateAgentConfig(USER_ACTOR, {
      employeeId,
      patch: {
        provider: provider === '' ? null : provider,
        model: provider === '' ? '' : model,
        systemInstructions: instructions,
        timeoutMs: Math.round(number(timeout) * 1000),
        maxIterations: number(iterations),
        maxTokens: number(tokens),
        maxCostUsd: cost.trim() === '' ? null : number(cost),
      },
    });
    if (!result.ok) {
      if (result.error.code === 'conflict' && result.error.reason === 'no_change') {
        onClose();
        return;
      }
      setError(result.error);
      return;
    }
    toast.success(
      'AI configuration saved',
      `${employee.name}: ${provider ? `${selected?.label ?? provider} · ${model}` : 'not connected'}.`,
    );
    onClose();
  };

  const isGemini = usesGeminiKey(provider);
  const keyBadge = !isGemini ? (
    service.kind === 'unreachable' ? (
      <Badge tone="danger">Provider service not running</Badge>
    ) : (
      <Badge tone="info">Model connection</Badge>
    )
  ) : service.kind === 'loading' ? (
    <Badge>Checking key…</Badge>
  ) : service.kind === 'unreachable' ? (
    <Badge tone="danger">Provider service not running</Badge>
  ) : service.status.configured ? (
    <Badge tone="success">API key configured</Badge>
  ) : (
    <Badge tone="warning">No API key</Badge>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`AI configuration for ${employee.name}`}
      description="Which model this employee uses and the limits of each run. What they may do is set in their access."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary">
            Save configuration
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
        {error && error.code !== 'validation' ? (
          <p role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        ) : null}
        <Select
          label="Provider"
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value);
            setError(null);
          }}
          options={[
            { value: '', label: 'Not connected' },
            ...registry.list().map((item) => ({ value: item.id, label: item.label })),
            // A configured connection that no longer exists stays visible, honestly labelled.
            ...(provider && !registry.get(provider)
              ? [{ value: provider, label: `${provider} (not available)` }]
              : []),
          ]}
          error={fieldError('provider')}
        />
        {provider ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {keyBadge}
              <Link
                to={`${ROUTES.settings}?tab=ai`}
                className="rounded-sm font-medium text-accent-strong hover:underline"
              >
                {isGemini ? 'Manage the API key' : 'Manage model connections'}
              </Link>
            </div>
            <div className="flex flex-col gap-2">
              <Input
                label="Model"
                hint="The model ID as the provider names it. Load the list to see what your key can use."
                value={model}
                list={listId}
                onChange={(event) => {
                  setModel(event.target.value);
                  setError(null);
                }}
                error={fieldError('model')}
                autoComplete="off"
              />
              <datalist id={listId}>
                {models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </datalist>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  icon={ListRestart}
                  loading={loadingModels}
                  disabled={service.kind !== 'ready' || (isGemini && !service.status.configured)}
                  onClick={() => void loadModels()}
                >
                  Load available models{models.length > 0 ? ` (${String(models.length)})` : ''}
                </Button>
                <Button
                  size="sm"
                  icon={PlugZap}
                  loading={testing}
                  disabled={service.kind !== 'ready' || (isGemini && !service.status.configured)}
                  onClick={() => void test()}
                >
                  Test connection
                </Button>
              </div>
            </div>
          </>
        ) : null}
        <Textarea
          label="Standing instructions"
          hint="Added to every run. They cannot widen what this employee may do."
          value={instructions}
          maxLength={AGENT_CONFIG_LIMITS.systemInstructions}
          onChange={(event) => {
            setInstructions(event.target.value);
          }}
          error={fieldError('systemInstructions')}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Time limit per run (seconds)"
            type="number"
            inputMode="numeric"
            value={timeout}
            onChange={(event) => {
              setTimeoutSeconds(event.target.value);
            }}
            error={fieldError('timeoutMs')}
          />
          <Input
            label="Most model calls per run"
            type="number"
            inputMode="numeric"
            value={iterations}
            onChange={(event) => {
              setIterations(event.target.value);
            }}
            error={fieldError('maxIterations')}
          />
          <Input
            label="Token budget per run"
            type="number"
            inputMode="numeric"
            value={tokens}
            onChange={(event) => {
              setTokens(event.target.value);
            }}
            error={fieldError('maxTokens')}
          />
          <Input
            label="Cost budget per run (US$, optional)"
            type="number"
            inputMode="decimal"
            step="0.01"
            value={cost}
            hint={
              selected && !selected.reportsCost
                ? `${selected.label} does not report cost, so runs with a cost budget will not start. Use the token budget.`
                : undefined
            }
            onChange={(event) => {
              setCost(event.target.value);
            }}
            error={fieldError('maxCostUsd')}
          />
        </div>
      </form>
    </Dialog>
  );
}
