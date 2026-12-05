import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Integration-test helpers for a local Postgres. Set TEST_DATABASE_URL to a
 * server where the user may CREATE DATABASE (e.g. postgres://postgres@localhost:54329/postgres).
 * Tests that need it are skipped when it isn't set.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

const MIGRATIONS = path.resolve(__dirname, '../../supabase/migrations');

/** The parts of Supabase's auth schema and roles that migrations 001–006 touch. */
const SUPABASE_AUTH_FIXTURE = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create table auth.users (
  id uuid primary key,
  email text,
  encrypted_password text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb,
  created_at timestamptz,
  updated_at timestamptz
);
create table auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null
);
create function auth.uid() returns uuid language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
`;

/** Create a fresh database with the Supabase auth fixture and migrations 001–005 applied. */
export async function createSupabaseLikeDb(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `phyt_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();

  const url = new URL(TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  await db.query(SUPABASE_AUTH_FIXTURE);
  for (const file of ['001_initial.sql', '002_tracker_settings.sql', '003_referral_source.sql', '004_marketing_opt_in.sql', '005_sms_opt_in.sql']) {
    await db.query(await readFile(path.join(MIGRATIONS, file), 'utf8'));
  }
  await db.query('grant all on all tables in schema public to anon, authenticated');
  await db.end();

  return {
    url: url.toString(),
    drop: async () => {
      const c = new Client({ connectionString: TEST_DATABASE_URL });
      await c.connect();
      await c.query(`drop database if exists ${name} with (force)`);
      await c.end();
    },
  };
}

/** Insert a Supabase-style user (auth.users + email identity) and a contacts row. */
export async function seedSupabaseUser(
  db: Client,
  u: { id: string; email: string; passwordHash: string; firstName?: string; lastName?: string; confirmed?: boolean; contact?: boolean },
) {
  await db.query(
    `insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
     values ($1, $2, $3, $4, $5, now() - interval '10 days', now() - interval '5 days')`,
    [
      u.id,
      u.email,
      u.passwordHash,
      u.confirmed === false ? null : new Date(),
      { first_name: u.firstName ?? 'Test', last_name: u.lastName ?? 'User', email: u.email },
    ],
  );
  await db.query(`insert into auth.identities (user_id, provider) values ($1, 'email')`, [u.id]);
  if (u.contact === false) return;
  await db.query(
    `insert into public.contacts (user_id, first_name, last_name, email) values ($1, $2, $3, $4)`,
    [u.id, u.firstName ?? 'Test', u.lastName ?? 'User', u.email],
  );
}
