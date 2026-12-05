// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { runMigration006 } from '../../scripts/run-migration-006.mjs';
import { TEST_DATABASE_URL, createSupabaseLikeDb, seedSupabaseUser } from './pg';

/**
 * End-to-end auth flows through the real server actions → Better Auth handler
 * → local Postgres, with Next's request headers/cookies and Resend stubbed.
 */

const HASH = '$2a$10$CPahpjTQbDz4YAL43hxnBuxZO/icNTD6LTw1WbLTGKFSn5H9UvF1m'; // 'correct-horse-battery'
const ANN = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'ann@example.com' };
const ORIGIN = 'http://localhost:3000';

// A cookie jar standing in for the browser + next/headers.
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({
      host: 'localhost:3000',
      'x-forwarded-proto': 'http',
      'user-agent': 'vitest',
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
    }),
  cookies: async () => ({
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      if (opts?.maxAge === 0 || value === '') jar.delete(name);
      else jar.set(name, value);
    },
  }),
}));

const sent = vi.hoisted(() => [] as { to: string; subject: string; html: string }[]);
vi.mock('@/lib/klaviyo', () => ({ syncMarketingOptIn: async () => {} }));

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const lastLink = () => {
  const html = sent.at(-1)?.html ?? '';
  return new URL(html.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
};

describe.skipIf(!TEST_DATABASE_URL)('auth flows through server actions (local Postgres)', () => {
  let drop: () => Promise<void>;
  let db: Client;
  let actions: typeof import('@/app/actions/auth');
  let getSessionUser: typeof import('@/lib/session').getSessionUser;
  let auth: typeof import('@/lib/auth').auth;
  let pool: typeof import('@/lib/db').pool;

  beforeAll(async () => {
    const created = await createSupabaseLikeDb();
    drop = created.drop;
    db = new Client({ connectionString: created.url });
    await db.connect();
    await seedSupabaseUser(db, { ...ANN, passwordHash: HASH, firstName: 'Ann' });
    await runMigration006({ connectionString: created.url, dryRun: false });

    process.env.DATABASE_URL = created.url;
    process.env.BETTER_AUTH_SECRET = 'test-secret-test-secret-test-secret-1234';
    process.env.BETTER_AUTH_URL = ORIGIN;
    process.env.RESEND_API_KEY = 're_test';
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init.body));
        sent.push({ to: body.to[0], subject: body.subject, html: body.html });
        return new Response('{"id":"x"}', { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    actions = await import('@/app/actions/auth');
    getSessionUser = (await import('@/lib/session')).getSessionUser;
    auth = (await import('@/lib/auth')).auth;
    pool = (await import('@/lib/db')).pool;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await pool?.end();
    await db?.end();
    await drop?.();
  });

  beforeEach(() => jar.clear());

  /** Follow an emailed link through the Better Auth handler, keeping cookies. */
  async function follow(link: URL) {
    const res = await auth.handler(
      new Request(link, { headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } }),
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }

  it('migrated user signs in with their old password, then signs out', async () => {
    expect(await actions.signIn(form({ email: 'ANN@example.com', password: 'wrong' }))).toMatchObject({ ok: false });
    expect(await actions.signIn(form({ email: 'ANN@example.com', password: 'correct-horse-battery' }))).toEqual({ ok: true });
    expect((await getSessionUser())?.id).toBe(ANN.id);

    await actions.signOut();
    expect(await getSessionUser()).toBeNull();
  });

  it('sign-up requires email confirmation, writes the contact, and the link signs in', async () => {
    const res = await actions.signUp(
      form({ firstName: 'Cy', lastName: 'New', email: 'cy@example.com', password: 'password-123', referralSource: 'nope' }),
    );
    expect(res).toEqual({ ok: true, needsConfirmation: true });

    const contact = await db.query('select first_name, last_name, email, referral_source from contacts where email = $1', ['cy@example.com']);
    expect(contact.rows).toEqual([{ first_name: 'Cy', last_name: 'New', email: 'cy@example.com', referral_source: null }]);

    // Unconfirmed users can't sign in; a fresh confirmation email is sent.
    const before = sent.length;
    expect(await actions.signIn(form({ email: 'cy@example.com', password: 'password-123' }))).toEqual({
      ok: false,
      error: "Please confirm your email first. We've sent you a new confirmation link.",
    });
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ to: 'cy@example.com', subject: 'Confirm your email' });

    const verify = await follow(lastLink());
    expect(verify.status).toBe(302);
    expect(verify.headers.get('location')).toBe('/tracker');
    expect((await getSessionUser())?.email).toBe('cy@example.com');
  });

  it('password reset: email link → /reset-password?token → new password works, old does not', async () => {
    expect(await actions.requestPasswordReset(form({ email: ANN.email }))).toEqual({ ok: true });
    expect(sent.at(-1)).toMatchObject({ to: ANN.email, subject: 'Reset your password' });

    const landing = await follow(lastLink());
    const to = new URL(landing.headers.get('location')!, ORIGIN);
    expect(to.pathname).toBe('/reset-password');
    const token = to.searchParams.get('token')!;
    expect(token).toBeTruthy();

    expect(await actions.updatePassword(form({ password: 'brand-new-pass', token }))).toEqual({ ok: true });
    expect((await getSessionUser())?.id).toBe(ANN.id); // signed in, as before

    jar.clear();
    expect(await actions.signIn(form({ email: ANN.email, password: 'correct-horse-battery' }))).toMatchObject({ ok: false });
    expect(await actions.signIn(form({ email: ANN.email, password: 'brand-new-pass' }))).toEqual({ ok: true });

    // The token is single-use.
    expect(await actions.updatePassword(form({ password: 'another-pass-1', token }))).toMatchObject({ ok: false });
  });

  it('reset request for an unknown email still reports success and sends nothing', async () => {
    const before = sent.length;
    expect(await actions.requestPasswordReset(form({ email: 'nobody@example.com' }))).toEqual({ ok: true });
    expect(sent.length).toBe(before);
  });
});
