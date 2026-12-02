import { Cable, PlugZap, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { refreshProviders } from '@/app/agentRuntime';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Card, CardBody, CardHeader } from '@/components/Card';
import { Field, Input } from '@/components/Field';
import { toast } from '@/components/toast/toastStore';
import { providerService, type ConnectionInfo } from '@/services/providerService';

/*
 * Model connections (Phase 2.2): any OpenAI-compatible endpoint, local or hosted.
 * Kept by the provider service; a key (optional) is write-only, like the Gemini
 * key, and is dropped if the connection's URL changes.
 */

const PRESETS = [
  { label: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { label: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
] as const;

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'connection';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; connections: readonly ConnectionInfo[] }
  | { kind: 'unreachable'; message: string };

export function ConnectionsCard() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  useEffect(() => {
    let live = true;
    void providerService.overview().then((result) => {
      if (!live) return;
      setState(
        result.ok
          ? { kind: 'ready', connections: result.value.connections }
          : { kind: 'unreachable', message: result.message },
      );
    });
    return () => {
      live = false;
    };
  }, []);

  const save = async (event: SyntheticEvent) => {
    event.preventDefault();
    const field = keyRef.current;
    const key = field?.value.trim() ?? '';
    if (field) field.value = '';
    setBusy('save');
    const result = await providerService.saveConnection(slug(label), {
      label: label.trim(),
      baseUrl: baseUrl.trim(),
      ...(key === '' ? {} : { key }),
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setLabel('');
    setBaseUrl('');
    setState({ kind: 'ready', connections: result.value });
    await refreshProviders();
    toast.success(
      'Connection saved',
      'Choose it as the provider in an employee’s AI configuration.',
    );
  };
  const remove = async (connection: ConnectionInfo) => {
    setBusy(connection.id);
    const result = await providerService.removeConnection(connection.id);
    setBusy(null);
    if (!result.ok) {
      toast.error('Not removed', result.message);
      return;
    }
    setState({ kind: 'ready', connections: result.value });
    await refreshProviders();
    toast.success('Connection removed', `${connection.label} and its key are gone.`);
  };
  const test = async (connection: ConnectionInfo) => {
    setBusy(`test-${connection.id}`);
    const result = await providerService.testProvider(`oai-${connection.id}`);
    setBusy(null);
    if (result.ok) toast.success(`Connected to ${connection.label}`);
    else toast.error('Connection failed', result.message);
  };

  return (
    <Card aria-labelledby="settings-ai-connections">
      <CardHeader
        id="settings-ai-connections"
        title="Model connections"
        icon={<Cable className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />}
        description="Any model that speaks the OpenAI-compatible API: local (Ollama, LM Studio, llama.cpp, vLLM) or hosted (OpenAI, OpenRouter, Groq …). The model must support tool calling."
      />
      <CardBody className="flex flex-col gap-4">
        {state.kind === 'unreachable' ? (
          <p role="note" className="rounded-md bg-surface-raised p-3 text-sm">
            {state.message}
          </p>
        ) : state.kind === 'loading' ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : state.connections.length === 0 ? (
          <p className="text-sm text-muted">No connections yet.</p>
        ) : (
          <ul
            className="divide-y divide-line rounded-lg border border-line"
            aria-label="Model connections"
          >
            {state.connections.map((connection) => (
              <li
                key={connection.id}
                className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{connection.label}</p>
                  <p className="text-xs break-all text-muted">{connection.baseUrl}</p>
                </div>
                <Badge tone={connection.hasKey ? 'success' : 'neutral'}>
                  {connection.hasKey ? 'Key saved' : 'No key'}
                </Badge>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    icon={PlugZap}
                    loading={busy === `test-${connection.id}`}
                    onClick={() => void test(connection)}
                  >
                    Test
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    icon={Trash2}
                    loading={busy === connection.id}
                    aria-label={`Remove ${connection.label}`}
                    onClick={() => void remove(connection)}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {state.kind !== 'unreachable' ? (
          <form id={formId} onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted">Start from:</span>
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="rounded-md border border-line px-2 py-1 hover:bg-surface-hover"
                  onClick={() => {
                    setLabel(preset.label);
                    setBaseUrl(preset.baseUrl);
                    setError(null);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Name"
                value={label}
                maxLength={60}
                onChange={(event) => {
                  setLabel(event.target.value);
                }}
                placeholder="Ollama"
              />
              <Input
                label="Base URL"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                }}
                placeholder="http://localhost:11434/v1"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Field
              label="API key (optional)"
              hint="Local models usually need none. Saving the same name again updates the connection; a key is never shown again."
              error={error ?? undefined}
            >
              {(control) => (
                <input
                  {...control}
                  ref={keyRef}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  name="connection-api-key"
                  className="h-9 w-full rounded-md border border-line-strong/80 bg-surface-sunken px-3 text-sm text-content placeholder:text-subtle focus:border-focus"
                />
              )}
            </Field>
            <div>
              <Button
                type="submit"
                variant="primary"
                icon={Plus}
                loading={busy === 'save'}
                disabled={label.trim() === '' || baseUrl.trim() === ''}
              >
                Save connection
              </Button>
            </div>
          </form>
        ) : null}
      </CardBody>
    </Card>
  );
}
