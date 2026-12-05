// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { runMigration006 } from '../../scripts/run-migration-006.mjs';
import { TEST_DATABASE_URL, createSupabaseLikeDb, seedSupabaseUser } from './pg';

const HASH = '$2a$10$abcdefghijklmnopqrstuuJ0u3m8bOQJ0b0jT2gTt0M6c9Gm1Zx8e';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe.skipIf(!TEST_DATABASE_URL)('migration 006 (local Postgres)', () => {
  let url: string;
  let drop: () => Promise<void>;
  let db: Client;

  beforeEach(async () => {
    ({ url, drop } = await createSupabaseLikeDb());
    db = new Client({ connectionString: url });
    await db.connect();
    await seedSupabaseUser(db, { id: A, email: 'Ann@Example.com', passwordHash: HASH, firstName: 'Ann', lastName: 'Lee' });
    await seedSupabaseUser(db, { id: B, email: 'bob@example.com', passwordHash: HASH, confirmed: false });
    await db.query(`insert into public.tracker_days (user_id, day_number, fruits) values ($1, 1, true)`, [A]);
  });

  afterEach(async () => {
    await db.end();
    await drop();
  });

  it('dry run reports counts and writes nothing', async () => {
    const report = await runMigration006({ connectionString: url, dryRun: true });
    expect(report).toMatchObject({
      mode: 'dry-run',
      auth_users: 2,
      auth_email_credentials: 2,
      users_unconfirmed: 1,
      users_to_copy: 2,
      credentials_to_copy: 2,
      policies_to_drop: 11,
    });
    expect(report.fks_to_repoint).toHaveLength(4);
    const { rows } = await db.query(`select to_regclass('public."user"') as t`);
    expect(rows[0].t).toBeNull();
  });

  it('copies users and credentials, repoints FKs, drops RLS, and leaves no auth references', async () => {
    const report = await runMigration006({ connectionString: url, dryRun: false });
    expect(report).toMatchObject({
      mode: 'apply',
      auth_users: 2,
      users_copied_this_run: 2,
      credentials_copied_this_run: 2,
      users_present: 2,
      credentials_present: 2,
      auth_references_in_public: [],
    });

    const users = await db.query(`select id, name, email, "emailVerified" from "user" order by email`);
    expect(users.rows).toEqual([
      { id: A, name: 'Ann Lee', email: 'ann@example.com', emailVerified: true },
      { id: B, name: 'Test User', email: 'bob@example.com', emailVerified: false },
    ]);
    const accounts = await db.query(
      `select "userId", "accountId", "providerId", password from account order by "userId"`,
    );
    expect(accounts.rows).toEqual([
      { userId: A, accountId: A, providerId: 'credential', password: HASH },
      { userId: B, accountId: B, providerId: 'credential', password: HASH },
    ]);

    const fks = await db.query(
      `select conrelid::regclass::text as tbl, confrelid::regclass::text as ref, confdeltype
         from pg_constraint where contype = 'f' and conrelid::regclass::text in
         ('contacts','tracker_state','tracker_days','feedback_submissions') order by 1`,
    );
    expect(fks.rows).toHaveLength(4);
    for (const fk of fks.rows) expect(fk).toMatchObject({ ref: '"user"', confdeltype: 'c' });

    const policies = await db.query(`select count(*)::int as n from pg_policies where schemaname = 'public'`);
    expect(policies.rows[0].n).toBe(0);
    const rls = await db.query(
      `select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity`,
    );
    expect(rls.rows[0].n).toBe(0);

    // Supabase Data API roles can no longer touch any table.
    const grants = await db.query(
      `select count(*)::int as n from information_schema.role_table_grants
        where table_schema = 'public' and grantee in ('anon', 'authenticated')`,
    );
    expect(grants.rows[0].n).toBe(0);

    // Existing data is intact and cascades from the new user table.
    await db.query(`delete from "user" where id = $1`, [A]);
    const left = await db.query(`select count(*)::int as n from tracker_days`);
    expect(left.rows[0].n).toBe(0);
  });

  it('rerun changes nothing, then picks up a late sign-up', async () => {
    await runMigration006({ connectionString: url, dryRun: false });
    const again = await runMigration006({ connectionString: url, dryRun: false });
    expect(again).toMatchObject({ users_copied_this_run: 0, credentials_copied_this_run: 0, users_present: 2 });

    // A sign-up on the old deployment lands in auth.users only.
    await seedSupabaseUser(db, { id: C, email: 'late@example.com', passwordHash: HASH, contact: false });
    const late = await runMigration006({ connectionString: url, dryRun: false });
    expect(late).toMatchObject({ users_copied_this_run: 1, credentials_copied_this_run: 1, users_present: 3 });
  });

  it('refuses and rolls back everything when counts do not match', async () => {
    // A user with no email can't be copied, so the copied count falls short.
    await db.query(`insert into auth.users (id, email, encrypted_password) values ($1, null, $2)`, [C, HASH]);

    await expect(runMigration006({ connectionString: url, dryRun: false })).rejects.toThrow(/count mismatch/);

    const { rows } = await db.query(
      `select to_regclass('public."user"') as t,
              (select count(*)::int from pg_policies where schemaname = 'public') as policies,
              (select confrelid::regclass::text from pg_constraint where conname = 'tracker_days_user_id_fkey') as ref`,
    );
    expect(rows[0]).toEqual({ t: null, policies: 11, ref: 'auth.users' });
  });
});
