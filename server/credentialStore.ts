import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/*
 * Where the provider service keeps API keys (Phase 2.1). Never the browser.
 *
 *  - An environment variable (e.g. GEMINI_API_KEY) wins and is read-only here:
 *    the key never touches disk or the browser at all.
 *  - Otherwise a JSON file outside the repository (default
 *    ~/.project-hq/credentials.json), created with owner-only permissions (0600
 *    on POSIX; on Windows the file inherits the user profile's ACL).
 *
 * The store has no "read the key back" API for callers outside the service.
 */

export type CredentialSource = 'environment' | 'file';

export interface CredentialStore {
  status(provider: string): Promise<{ configured: boolean; source: CredentialSource | null }>;
  /** For the service's own outbound calls only. */
  resolve(provider: string): Promise<string | null>;
  save(provider: string, key: string): Promise<void>;
  remove(provider: string): Promise<'removed' | 'environment' | 'none'>;
}

export interface CredentialStoreOptions {
  readonly file: string;
  /** Environment variable per provider, e.g. { gemini: 'GEMINI_API_KEY' }. */
  readonly envVars: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

const KEY_SHAPE = /^[\x21-\x7e]{16,256}$/;

/** A plausible API key: printable ASCII, no spaces, 16–256 characters. */
export function isPlausibleKey(key: unknown): key is string {
  return typeof key === 'string' && KEY_SHAPE.test(key);
}

export function createFileCredentialStore(options: CredentialStoreOptions): CredentialStore {
  const env = options.env ?? process.env;
  const fromEnv = (provider: string): string | null => {
    const name = options.envVars[provider];
    const value = name ? env[name] : undefined;
    return value && value.trim() !== '' ? value.trim() : null;
  };
  const readAll = async (): Promise<Record<string, string>> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(options.file, 'utf8'));
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  };
  const writeAll = async (all: Record<string, string>) => {
    await mkdir(dirname(options.file), { recursive: true, mode: 0o700 });
    await writeFile(options.file, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    await chmod(options.file, 0o600).catch(() => undefined);
  };
  return {
    async status(provider) {
      if (fromEnv(provider)) return { configured: true, source: 'environment' };
      const stored = (await readAll())[provider];
      return typeof stored === 'string' && stored !== ''
        ? { configured: true, source: 'file' }
        : { configured: false, source: null };
    },
    async resolve(provider) {
      const environment = fromEnv(provider);
      if (environment) return environment;
      const stored = (await readAll())[provider];
      return typeof stored === 'string' && stored !== '' ? stored : null;
    },
    async save(provider, key) {
      const all = await readAll();
      all[provider] = key;
      await writeAll(all);
    },
    async remove(provider) {
      if (fromEnv(provider)) return 'environment';
      const all = await readAll();
      if (!(provider in all)) return 'none';
      const rest = Object.fromEntries(Object.entries(all).filter(([name]) => name !== provider));
      if (Object.keys(rest).length === 0) await rm(options.file, { force: true });
      else await writeAll(rest);
      return 'removed';
    },
  };
}
