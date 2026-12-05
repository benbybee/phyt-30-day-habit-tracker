// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import type { ReactElement } from 'react';
import { runMigration006 } from '../../scripts/run-migration-006.mjs';
import { TEST_DATABASE_URL, createSupabaseLikeDb, seedSupabaseUser } from './pg';

// Independent-implementation $2a$10$ hash of 'correct-horse-battery' (Supabase format).
const HASH = '$2a$10$CPahpjTQbDz4YAL43hxnBuxZO/icNTD6LTw1WbLTGKFSn5H9UvF1m';
const A = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'ann@example.com', name: 'Ann' };
const B = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'bob@example.com', name: 'Bob' };

// The signed-in user, as the server session would resolve it.
const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string } }));
vi.mock('@/lib/session', () => ({
  getSessionUser: async () => session.user,
  getAdminUser: async () =>
    session.user && (process.env.ADMIN_EMAILS ?? '').split(',').includes(session.user.email)
      ? session.user
      : null,
}));

const day = (dayNumber: number, extra: Record<string, unknown> = {}) => ({
  dayNumber, fruits: true, veggies: false, fiberSpice: false, other: false,
  completed: false, completedAt: null, ...extra,
});

describe.skipIf(!TEST_DATABASE_URL)('server-side auth and per-user isolation (local Postgres)', () => {
  let drop: () => Promise<void>;
  let db: Client;
  let mod: {
    auth: typeof import('@/lib/auth').auth;
    actions: typeof import('@/app/actions/tracker');
    TrackerPage: typeof import('@/app/tracker/page').default;
    exportContacts: typeof import('@/app/admin/export/contacts/route').GET;
    pool: typeof import('@/lib/db').pool;
  };

  beforeAll(async () => {
    const created = await createSupabaseLikeDb();
    drop = created.drop;
    db = new Client({ connectionString: created.url });
    await db.connect();
    await seedSupabaseUser(db, { ...A, passwordHash: HASH, firstName: A.name });
    await seedSupabaseUser(db, { ...B, passwordHash: HASH, firstName: B.name });
    await runMigration006({ connectionString: created.url, dryRun: false });

    process.env.DATABASE_URL = created.url;
    process.env.BETTER_AUTH_SECRET = 'test-secret-test-secret-test-secret-1234';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.ADMIN_EMAILS = 'boss@example.com';
    mod = {
      auth: (await import('@/lib/auth')).auth,
      actions: await import('@/app/actions/tracker'),
      TrackerPage: (await import('@/app/tracker/page')).default,
      exportContacts: (await import('@/app/admin/export/contacts/route')).GET,
      pool: (await import('@/lib/db')).pool,
    };
  });

  afterAll(async () => {
    await mod?.pool.end();
    await db?.end();
    await drop?.();
  });

  beforeEach(() => {
    session.user = null;
  });

  describe('Better Auth on migrated users', () => {
    it('signs in a migrated user with their existing Supabase password', async () => {
      const res = await mod.auth.api.signInEmail({
        body: { email: A.email, password: 'correct-horse-battery' },
      });
      expect(res.user.id).toBe(A.id);
      expect(res.token).toBeTruthy();
    });

    it('rejects a wrong password', async () => {
      await expect(
        mod.auth.api.signInEmail({ body: { email: A.email, password: 'wrong-password' } }),
      ).rejects.toThrow();
    });
  });

  describe('tracker writes are scoped to the session user', () => {
    it('rejects writes with no session', async () => {
      expect(await mod.actions.saveDaysAction([day(1)])).toEqual({ ok: false, error: 'Not signed in.' });
      expect(await mod.actions.submitFeedbackAction(5, 'hi')).toMatchObject({ ok: false });
      const { rows } = await db.query('select count(*)::int as n from tracker_days');
      expect(rows[0].n).toBe(0);
    });

    it("ignores a client-supplied user id: A's write lands on A, never B", async () => {
      session.user = { id: A.id, email: A.email };
      const forged = [{ ...day(3), user_id: B.id, userId: B.id }];
      expect(await mod.actions.saveDaysAction(forged)).toEqual({ ok: true });
      expect(
        await mod.actions.saveStateAction({
          otherLabel: 'Walk', fiberSpiceEnabled: true, rewardUnlocked: false,
          rewardClaimedAt: null, rewardDismissed: false, user_id: B.id,
        }),
      ).toEqual({ ok: true });

      const days = await db.query('select user_id, day_number from tracker_days');
      expect(days.rows).toEqual([{ user_id: A.id, day_number: 3 }]);
      const state = await db.query('select user_id, other_label from tracker_state');
      expect(state.rows).toEqual([{ user_id: A.id, other_label: 'Walk' }]);
    });

    it("B can't read A's tracker or contact, and B's clear doesn't touch A", async () => {
      session.user = { id: B.id, email: B.email };
      const page = (await mod.TrackerPage()) as ReactElement<{
        firstName?: string;
        initialSnapshot: { days: { fruits: boolean }[]; otherLabel: string };
      }>;
      expect(page.props.firstName).toBe('Bob');
      expect(page.props.initialSnapshot.otherLabel).toBe('Other');
      expect(page.props.initialSnapshot.days.some((d) => d.fruits)).toBe(false);

      expect(await mod.actions.clearTrackerAction({ otherLabel: 'Other', fiberSpiceEnabled: true })).toEqual({ ok: true });
      const aDays = await db.query('select count(*)::int as n from tracker_days where user_id = $1', [A.id]);
      expect(aDays.rows[0].n).toBe(1);
    });

    it('feedback is recorded for the session user only', async () => {
      session.user = { id: B.id, email: B.email };
      expect(await mod.actions.submitFeedbackAction(4, '  Great  ')).toEqual({ ok: true });
      const { rows } = await db.query('select user_id, rating, comments from feedback_submissions');
      expect(rows).toEqual([{ user_id: B.id, rating: 4, comments: 'Great' }]);
    });

    it('rejects malformed input', async () => {
      session.user = { id: A.id, email: A.email };
      expect(await mod.actions.saveDaysAction([day(31)])).toMatchObject({ ok: false });
      expect(await mod.actions.saveDaysAction([{ ...day(2), fruits: 'yes' }])).toMatchObject({ ok: false });
      expect(await mod.actions.submitFeedbackAction(9, null)).toMatchObject({ ok: false });
    });
  });

  describe('admin exports', () => {
    it('return 404 to a signed-in non-admin', async () => {
      session.user = { id: A.id, email: A.email };
      expect((await mod.exportContacts()).status).toBe(404);
    });

    it('return the CSV to an admin', async () => {
      session.user = { id: A.id, email: 'boss@example.com' };
      const res = await mod.exportContacts();
      expect(res.status).toBe(200);
      const csv = await res.text();
      expect(csv).toContain(A.email);
      expect(csv).toContain(B.email);
    });
  });
});
