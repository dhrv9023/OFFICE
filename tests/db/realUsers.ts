import { randomBytes } from 'node:crypto';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import { localStack } from './localStack';

/*
 * Real users of the LOCAL GoTrue (Supabase Auth) for the G2 isolation matrix.
 * Users are created (or reused) through the admin API with the local service key,
 * a TEST-FIXTURE-ONLY use. Each run sets a fresh random password, signs in with the
 * password grant, and VERIFIES the returned access token with jose (signature via
 * the published JWKS, issuer, audience, expiry), exactly the checks the G4 API will
 * make before it lets a subject reach the database. Tokens are never printed.
 */

export interface RealUser {
  readonly email: string;
  readonly id: string;
  readonly accessToken: string;
  /** The verified claims, as the API would set them in `request.jwt.claims`. */
  readonly claims: JWTPayload;
}

const admin = async (path: string, init: RequestInit = {}) => {
  const { apiUrl, serviceRoleKey } = localStack();
  const response = await fetch(`${apiUrl}/auth/v1/admin${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  if (!response.ok) throw new Error(`GoTrue admin ${path} failed with ${String(response.status)}`);
  return (await response.json()) as Record<string, unknown>;
};

async function findUser(email: string): Promise<string | null> {
  const list = await admin('/users?page=1&per_page=1000');
  const users = (list.users ?? []) as { id: string; email?: string }[];
  return users.find((user) => user.email === email)?.id ?? null;
}

export async function verifyAccessToken(token: string): Promise<JWTPayload> {
  const { apiUrl, jwtSecret } = localStack();
  const issuer = `${apiUrl}/auth/v1`;
  const { alg } = decodeProtectedHeader(token);
  const options = { issuer, audience: 'authenticated' };
  if (alg === 'HS256') {
    return (await jwtVerify(token, new TextEncoder().encode(jwtSecret), options)).payload;
  }
  const keys = createRemoteJWKSet(new URL(`${apiUrl}/auth/v1/.well-known/jwks.json`));
  return (await jwtVerify(token, keys, options)).payload;
}

export async function realUser(label: string): Promise<RealUser> {
  // GoTrue stores emails lowercased; compare in the same form.
  const email = `phase29-g2-${label}@example.test`.toLowerCase();
  const password = randomBytes(24).toString('base64url');
  const existing = await findUser(email);
  if (existing) {
    await admin(`/users/${existing}`, { method: 'PUT', body: JSON.stringify({ password }) });
  } else {
    await admin('/users', {
      method: 'POST',
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
  }
  const { apiUrl, anonKey } = localStack();
  const response = await fetch(`${apiUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Sign-in for ${label} failed with ${String(response.status)}`);
  const session = (await response.json()) as { access_token: string; user: { id: string } };
  const claims = await verifyAccessToken(session.access_token);
  if (claims.sub !== session.user.id) throw new Error('Verified subject does not match the user.');
  return { email, id: session.user.id, accessToken: session.access_token, claims };
}
