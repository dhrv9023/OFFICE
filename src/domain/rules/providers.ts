import type { OrganizationId } from '../ids';
import { err, ok, type Result } from '../result';
import type { ExecutorCapability } from './jobs';

/*
 * Model provider configuration as an organization will own it (Phase 2.8).
 * Three modes, one shape:
 *
 *   managed  Project HQ's own provider account, run by the cloud service;
 *            the organization never sees or supplies a key.
 *   byok     The organization's own key ("bring your own key"), stored by the
 *            SERVER in a secret store; the configuration holds only an opaque
 *            reference to it (credentialRef).
 *   local    A model on the founder's machine (Ollama, LM Studio), reached only
 *            by the founder's local executor; no key leaves the device.
 *
 * A configuration is METADATA: safe to show an admin, to export, to log. It
 * never holds a secret. Today the local provider service (server/) is the only
 * place a key exists; this shape is what the Phase 2.9 table stores.
 */

export const PROVIDER_MODES = ['managed', 'byok', 'local'] as const;
export type ProviderMode = (typeof PROVIDER_MODES)[number];

export const PROVIDER_KINDS = ['gemini', 'openai_compatible'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export interface ProviderCapabilities {
  readonly toolCalling: boolean;
  readonly structuredOutput: boolean;
  /** Reported cost per call (only some providers do). */
  readonly reportsCost: boolean;
  readonly contextTokens: number | null;
}

export interface ProviderConfiguration {
  readonly id: string;
  readonly organizationId: OrganizationId;
  readonly mode: ProviderMode;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly model: string;
  /** For openai_compatible / local endpoints; null for managed. */
  readonly baseUrl: string | null;
  /**
   * byok only: an opaque server-side reference (`cred_<id>`), resolved only by
   * the server or the executor that runs the call. Never the key.
   */
  readonly credentialRef: string | null;
  readonly capabilities: ProviderCapabilities;
}

/** Which executors may run a call through this configuration. */
export function requiredCapability(mode: ProviderMode): ExecutorCapability {
  return mode === 'managed'
    ? 'provider:managed'
    : mode === 'byok'
      ? 'provider:byok'
      : 'provider:local';
}

/*
 * Values that look like credentials. Deliberately broad: a false positive costs
 * the admin a rename; a false negative puts a secret in client-visible data.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/, // Google API keys
  /\bsk-[A-Za-z0-9_-]{16,}/, // OpenAI-style keys
  /\bsk-ant-[A-Za-z0-9_-]{16,}/, // Anthropic keys
  /\bBearer\s+\S{12,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:api[_-]?key|secret|token|password)\s*[=:]\s*\S{6,}/i,
  /[?&](?:key|api_key|token|access_token)=[^&\s]{6,}/i, // keys in URLs
];

export const looksLikeSecret = (value: string): boolean =>
  SECRET_PATTERNS.some((pattern) => pattern.test(value));

const CREDENTIAL_REF = /^cred_[A-Za-z0-9-]{4,64}$/;
const LOCAL_HOST = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:\/|$)/;

export interface ProviderConfigProblem {
  readonly field: keyof ProviderConfiguration | 'capabilities';
  readonly message: string;
}

/** Rejects any configuration that carries, or could leak, a secret. */
export function validateProviderConfiguration(
  config: ProviderConfiguration,
): Result<ProviderConfiguration, readonly ProviderConfigProblem[]> {
  const problems: ProviderConfigProblem[] = [];
  for (const field of ['id', 'label', 'model', 'baseUrl', 'credentialRef'] as const) {
    const value = config[field];
    if (typeof value === 'string' && looksLikeSecret(value)) {
      problems.push({ field, message: 'This looks like a secret; secrets are never stored here.' });
    }
  }
  if (config.label.trim() === '' || config.model.trim() === '') {
    problems.push({ field: 'label', message: 'A provider needs a label and a model.' });
  }
  if (config.mode === 'byok') {
    if (config.credentialRef === null || !CREDENTIAL_REF.test(config.credentialRef)) {
      problems.push({
        field: 'credentialRef',
        message: 'Bring-your-own-key needs a server-side credential reference (cred_…).',
      });
    }
  } else if (config.credentialRef !== null) {
    problems.push({
      field: 'credentialRef',
      message: `A ${config.mode} provider has no credential reference.`,
    });
  }
  if (config.mode === 'local' && (config.baseUrl === null || !LOCAL_HOST.test(config.baseUrl))) {
    problems.push({
      field: 'baseUrl',
      message: 'A local provider must be on this machine (http://127.0.0.1 or localhost).',
    });
  }
  if (config.mode === 'managed' && config.baseUrl !== null) {
    problems.push({ field: 'baseUrl', message: 'A managed provider is chosen by the service.' });
  }
  if (config.baseUrl?.includes('@')) {
    problems.push({ field: 'baseUrl', message: 'Credentials in a URL are not allowed.' });
  }
  return problems.length === 0 ? ok(config) : err(problems);
}
