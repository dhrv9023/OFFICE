import { execSync } from 'node:child_process';
import pg from 'pg';

/*
 * Connection details of the LOCAL Supabase stack, read from `supabase status` and
 * kept in memory only (never printed). Refuses anything but a loopback database:
 * these tests must never touch a hosted project.
 */
export interface LocalStack {
  readonly dbUrl: string;
  readonly apiUrl: string;
  readonly anonKey: string;
}

let cached: LocalStack | null = null;

export function localStack(): LocalStack {
  if (cached) return cached;
  const out = execSync('npx supabase status -o env', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const env: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0)
      env[line.slice(0, at).trim()] = line
        .slice(at + 1)
        .trim()
        .replace(/^"|"$/g, '');
  }
  const dbUrl = env.DB_URL ?? '';
  if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(dbUrl)) {
    throw new Error('Refusing to run: DB_URL is missing or not the local (loopback) stack.');
  }
  cached = {
    dbUrl,
    apiUrl: env.API_URL ?? '',
    anonKey: env.ANON_KEY ?? env.PUBLISHABLE_KEY ?? '',
  };
  return cached;
}

export async function connect(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: localStack().dbUrl });
  await client.connect();
  return client;
}
