import type { IncomingMessage, ServerResponse } from 'node:http';

/* Shared HTTP helpers of the provider service (Phase 2.1–2.2). */

const MAX_BODY = 2 * 1024 * 1024;

export type Kind =
  | 'authentication'
  | 'missing_credential'
  | 'rate_limited'
  | 'unavailable'
  | 'timeout'
  | 'invalid_request'
  | 'invalid_response'
  | 'unknown';

export class ServiceError extends Error {
  readonly status: number;
  readonly kind: Kind;
  retryAfterMs: number | null = null;
  constructor(status: number, kind: Kind, message: string) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

export function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY)
      throw new ServiceError(413, 'invalid_request', 'The request is too large.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') as unknown;
  } catch {
    throw new ServiceError(400, 'invalid_request', 'The request body is not JSON.');
  }
}

/** Removes anything that could be a key from text we pass back. */
export function scrub(text: string, secret: string | null): string {
  let out = text;
  if (secret) out = out.split(secret).join('[redacted]');
  return out
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/key=[^&\s"]+/gi, 'key=[redacted]')
    .slice(0, 300);
}
