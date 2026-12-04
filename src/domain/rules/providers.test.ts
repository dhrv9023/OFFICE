import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../seed';
import { createExport, serializeExport } from '../snapshot/format';
import {
  looksLikeSecret,
  requiredCapability,
  validateProviderConfiguration,
  type ProviderConfiguration,
} from './providers';

/*
 * Phase 2.8: provider configuration is metadata; a secret is never accepted.
 * Fake key-shaped strings below are built at runtime so no key-like literal
 * sits in the source.
 */

const fakeGoogleKey = ['AI', 'za', 'Sy', 'X'.repeat(33)].join('');
const fakeOpenAiKey = ['sk', '-', 'proj', 'Y'.repeat(30)].join('');

const base: ProviderConfiguration = {
  id: 'prv_1',
  organizationId: 'org_a',
  mode: 'byok',
  kind: 'gemini',
  label: 'Our Gemini',
  model: 'gemini-2.5-flash',
  baseUrl: null,
  credentialRef: 'cred_abc123',
  capabilities: {
    toolCalling: true,
    structuredOutput: true,
    reportsCost: false,
    contextTokens: null,
  },
};

const problems = (config: ProviderConfiguration) => {
  const result = validateProviderConfiguration(config);
  return result.ok ? [] : result.error.map((problem) => problem.field);
};

describe('provider configuration boundaries (Phase 2.8)', () => {
  it('accepts managed, byok (with a reference) and local configurations', () => {
    expect(problems(base)).toEqual([]);
    expect(problems({ ...base, mode: 'managed', credentialRef: null })).toEqual([]);
    expect(
      problems({
        ...base,
        mode: 'local',
        kind: 'openai_compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        credentialRef: null,
      }),
    ).toEqual([]);
  });

  it('refuses a key anywhere in the configuration', () => {
    expect(problems({ ...base, credentialRef: fakeGoogleKey })).toContain('credentialRef');
    expect(problems({ ...base, label: `key ${fakeOpenAiKey}` })).toContain('label');
    expect(
      problems({
        ...base,
        mode: 'local',
        credentialRef: null,
        baseUrl: `http://127.0.0.1:1234/v1?key=${'z'.repeat(12)}`,
      }),
    ).toContain('baseUrl');
    expect(
      problems({ ...base, mode: 'local', credentialRef: null, baseUrl: 'http://u:p@127.0.0.1/' }),
    ).toContain('baseUrl');
  });

  it('byok needs a server-side reference; other modes may not carry one', () => {
    expect(problems({ ...base, credentialRef: null })).toContain('credentialRef');
    expect(problems({ ...base, mode: 'managed', credentialRef: 'cred_abc123' })).toContain(
      'credentialRef',
    );
  });

  it('a local provider must be on this machine', () => {
    expect(
      problems({ ...base, mode: 'local', credentialRef: null, baseUrl: 'https://example.com/v1' }),
    ).toContain('baseUrl');
  });

  it('maps each mode to the executor capability the job contract requires', () => {
    expect(requiredCapability('managed')).toBe('provider:managed');
    expect(requiredCapability('byok')).toBe('provider:byok');
    expect(requiredCapability('local')).toBe('provider:local');
  });

  it('recognises common key shapes and leaves ordinary text alone', () => {
    expect(looksLikeSecret(fakeGoogleKey)).toBe(true);
    expect(looksLikeSecret(fakeOpenAiKey)).toBe(true);
    expect(looksLikeSecret(`Authorization: Bearer ${'q'.repeat(20)}`)).toBe(true);
    expect(looksLikeSecret('gemini-2.5-flash')).toBe(false);
    expect(looksLikeSecret('Our marketing model')).toBe(false);
  });

  it('a workspace export carries no provider secret (there is none in client data)', () => {
    const json = serializeExport(createExport(createSeedWorkspace(), [], '2026-12-04T00:00:00Z'));
    expect(looksLikeSecret(json)).toBe(false);
  });
});
