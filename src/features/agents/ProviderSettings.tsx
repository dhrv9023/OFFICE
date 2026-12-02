import { KeyRound, PlugZap, Trash2 } from 'lucide-react';
import { useId, useRef, useState, type SyntheticEvent } from 'react';
import { commands } from '@/commands';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Card, CardBody, CardHeader } from '@/components/Card';
import { Field, Select } from '@/components/Field';
import { toast } from '@/components/toast/toastStore';
import { USER_ACTOR } from '@/domain/types';
import { providerService } from '@/services/providerService';
import { useWorkspace } from '@/stores/workspace';
import { ConnectionsCard } from './ConnectionsCard';
import { useProviderStatus } from './useProviderStatus';

/*
 * The founder's AI provider settings (Phase 2.1).
 *
 * The API key is entered here and sent once to the local provider service, which
 * keeps it. It is never stored in the browser, never shown again, and the field
 * is uncontrolled so the key is not held in React state.
 */

export function ProviderSettings() {
  return (
    <div className="flex flex-col gap-6">
      <CredentialCard />
      <ConnectionsCard />
      <ApprovalPolicyCard />
    </div>
  );
}

export function CredentialCard() {
  const { state, setState } = useProviderStatus();
  const keyRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: SyntheticEvent) => {
    event.preventDefault();
    const field = keyRef.current;
    const key = field?.value.trim() ?? '';
    if (field) field.value = '';
    if (key === '') {
      setError('Paste an API key first.');
      return;
    }
    setBusy('save');
    const result = await providerService.saveCredential(key);
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setState({ kind: 'ready', status: result.value });
    toast.success('API key saved', 'Kept by the provider service. It is never shown again.');
  };
  const remove = async () => {
    setBusy('remove');
    const result = await providerService.removeCredential();
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setState({ kind: 'ready', status: result.value });
    toast.success('API key removed', 'AI employees cannot run until a key is added again.');
  };
  const test = async () => {
    setBusy('test');
    const result = await providerService.testConnection();
    setBusy(null);
    if (result.ok) toast.success('Connected to Google Gemini', 'The key works.');
    else toast.error('Connection failed', result.message);
  };

  const configured = state.kind === 'ready' && state.status.configured;
  return (
    <Card aria-labelledby="settings-ai-key">
      <CardHeader
        id="settings-ai-key"
        title="Google Gemini API key"
        icon={<KeyRound className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />}
        description="Held by the local Project HQ provider service, never by this browser. You can replace or remove it, but it is never shown again."
        action={
          state.kind === 'loading' ? (
            <Badge>Checking…</Badge>
          ) : state.kind === 'unreachable' ? (
            <Badge tone="danger">Service not running</Badge>
          ) : configured ? (
            <Badge tone="success">
              Configured{state.status.source === 'environment' ? ' (environment)' : ''}
            </Badge>
          ) : (
            <Badge tone="warning">No key</Badge>
          )
        }
      />
      <CardBody>
        {state.kind === 'unreachable' ? (
          <p role="note" className="rounded-md bg-surface-raised p-3 text-sm">
            {state.message} It runs next to the app on this computer and is the only place the key
            is kept.
          </p>
        ) : (
          <form id={formId} onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
            {state.kind === 'ready' && state.status.source === 'environment' ? (
              <p className="text-sm text-muted">
                The key comes from the GEMINI_API_KEY environment variable of the provider service.
                Change it there.
              </p>
            ) : (
              <Field
                label={configured ? 'Replace the API key' : 'API key'}
                error={error ?? undefined}
              >
                {(control) => (
                  <input
                    {...control}
                    ref={keyRef}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    name="gemini-api-key"
                    placeholder={
                      configured
                        ? 'Paste a new key to replace the current one'
                        : 'Paste your Gemini API key'
                    }
                    className="h-9 w-full rounded-md border border-line-strong/80 bg-surface-sunken px-3 text-sm text-content placeholder:text-subtle focus:border-focus"
                  />
                )}
              </Field>
            )}
            <div className="flex flex-wrap gap-2">
              {state.kind === 'ready' && state.status.source !== 'environment' ? (
                <Button type="submit" variant="primary" icon={KeyRound} loading={busy === 'save'}>
                  {configured ? 'Replace key' : 'Save key'}
                </Button>
              ) : null}
              <Button
                icon={PlugZap}
                disabled={!configured}
                loading={busy === 'test'}
                onClick={() => void test()}
              >
                Test connection
              </Button>
              {configured && state.status.source === 'file' ? (
                <Button
                  variant="danger"
                  icon={Trash2}
                  loading={busy === 'remove'}
                  onClick={() => void remove()}
                >
                  Remove key
                </Button>
              ) : null}
            </div>
          </form>
        )}
      </CardBody>
    </Card>
  );
}

const EXPIRY_OPTIONS = [
  { value: '60', label: '1 hour' },
  { value: '240', label: '4 hours' },
  { value: '1440', label: '24 hours (default)' },
  { value: '4320', label: '3 days' },
  { value: '10080', label: '7 days' },
];

function ApprovalPolicyCard() {
  const minutes = useWorkspace((state) => state.settings.approvalExpiryMinutes);
  const options = EXPIRY_OPTIONS.some((option) => option.value === String(minutes))
    ? EXPIRY_OPTIONS
    : [...EXPIRY_OPTIONS, { value: String(minutes), label: `${String(minutes)} minutes` }];
  return (
    <Card aria-labelledby="settings-ai-approvals">
      <CardHeader
        id="settings-ai-approvals"
        title="Approval requests"
        description="A request nobody decides in time expires and can never be applied. The employee’s run ends. Applies to new requests."
      />
      <CardBody className="max-w-sm">
        <Select
          label="Requests expire after"
          value={String(minutes)}
          options={options}
          onChange={(event) => {
            const result = commands.updateWorkspaceSettings(USER_ACTOR, {
              patch: { approvalExpiryMinutes: Number(event.target.value) },
            });
            if (result.ok) toast.success('Approval policy updated');
            else if (!(result.error.code === 'conflict' && result.error.reason === 'no_change')) {
              toast.error('Not changed', result.error.message);
            }
          }}
        />
      </CardBody>
    </Card>
  );
}
