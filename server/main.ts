import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createFileConnectionStore } from './connections.ts';
import { createFileCredentialStore } from './credentialStore.ts';
import { createProviderService } from './providerService.ts';

/*
 * Starts the local provider service: `npm run provider-service`.
 *
 *   PROJECT_HQ_PROVIDER_PORT      port on 127.0.0.1 (default 8787)
 *   PROJECT_HQ_CREDENTIALS_FILE   key file (default ~/.project-hq/credentials.json)
 *   PROJECT_HQ_ALLOWED_ORIGINS    comma-separated app origins
 *   GEMINI_API_KEY                optional; if set, used instead of the file
 *   PROJECT_HQ_CONNECTIONS_FILE   model connections (default ~/.project-hq/connections.json)
 *   PROJECT_HQ_GEMINI_BASE        TESTING ONLY: a loopback URL standing in for the
 *                                 Gemini API (browser tests use a scripted fake).
 *                                 Anything but http://127.0.0.1:<port> is refused,
 *                                 so a key can never be sent to another host.
 */

const port = Number(process.env.PROJECT_HQ_PROVIDER_PORT ?? 8787);
const file =
  process.env.PROJECT_HQ_CREDENTIALS_FILE ?? join(homedir(), '.project-hq', 'credentials.json');
const allowedOrigins = (
  process.env.PROJECT_HQ_ALLOWED_ORIGINS ??
  'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const override = process.env.PROJECT_HQ_GEMINI_BASE;
if (override !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(override)) {
  console.error('PROJECT_HQ_GEMINI_BASE must be http://127.0.0.1:<port> (testing only).');
  process.exit(1);
}

const connectionsFile =
  process.env.PROJECT_HQ_CONNECTIONS_FILE ?? join(homedir(), '.project-hq', 'connections.json');

const handle = createProviderService({
  connections: createFileConnectionStore(connectionsFile),
  ...(override ? { geminiBase: override } : {}),
  credentials: createFileCredentialStore({ file, envVars: { gemini: 'GEMINI_API_KEY' } }),
  allowedOrigins,
});

createServer((req, res) => {
  void handle(req, res);
}).listen(port, '127.0.0.1', () => {
  console.log(`Project HQ provider service on http://127.0.0.1:${String(port)}`);
  if (override) console.log(`  TESTING: Gemini API replaced by ${override}`);
  console.log(`  allowed app origins: ${allowedOrigins.join(', ')}`);
  console.log(
    `  credentials: ${process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY (environment)' : file}`,
  );
});
