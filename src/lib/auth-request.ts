import { cookies, headers } from 'next/headers';
import { parseSetCookieHeader, toCookieOptions } from 'better-auth/cookies';
import { auth } from './auth';

type AuthResponse = { ok: boolean; status: number; data: Record<string, unknown> | null };

/**
 * Call a Better Auth endpoint from a server action through its HTTP handler
 * (not auth.api), so the built-in rate limiter and origin check apply exactly
 * as they would to a browser request. The caller's IP, user agent, origin and
 * cookies are forwarded; any Set-Cookie on the response is applied.
 */
export async function authRequest(path: string, body?: unknown): Promise<AuthResponse> {
  const incoming = await headers();
  const host = incoming.get('host') ?? 'localhost:3000';
  const proto = incoming.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  const origin = `${proto}://${host}`;

  const forwarded = new Headers({ 'content-type': 'application/json', origin });
  for (const name of ['cookie', 'user-agent', 'x-forwarded-for', 'x-real-ip']) {
    const value = incoming.get(name);
    if (value) forwarded.set(name, value);
  }

  const res = await auth.handler(
    new Request(`${origin}/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: forwarded,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    const store = await cookies();
    parseSetCookieHeader(setCookie).forEach((value, name) => {
      if (name) store.set(name, value.value, toCookieOptions(value));
    });
  }

  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null; // non-JSON bodies (e.g. 429 "Too many requests") carry no fields we use
  }
  return { ok: res.ok, status: res.status, data };
}

/** A user-facing message for a failed auth response. */
export function authErrorMessage(res: AuthResponse, fallback: string): string {
  if (res.status === 429) return 'Too many attempts. Please wait a minute and try again.';
  const message = res.data?.message;
  return typeof message === 'string' && message ? message : fallback;
}
