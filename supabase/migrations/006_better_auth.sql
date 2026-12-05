-- =============================================================================
-- 006 — Move auth from Supabase Auth (auth.users) to Better Auth.
--
-- One statement, so it is atomic: either everything below applies or nothing
-- does. Safe to rerun: each run copies only users not yet copied (late
-- sign-ups) and every DDL step is idempotent.
--
--   1. Create Better Auth tables: "user" (uuid id), session, account,
--      verification, "rateLimit".
--   2. Copy auth.users -> "user" (same id, email, emailVerified from
--      email_confirmed_at, name from raw_user_meta_data, timestamps) and each
--      email identity -> account (providerId 'credential', password =
--      encrypted_password, which is bcrypt $2a$…).
--   3. Refuse (raise, rolling everything back) unless every auth.users row and
--      every email credential is present in the new tables.
--   4. Repoint every public.* foreign key on auth.users(id) to "user"(id),
--      ON DELETE CASCADE.
--   5. Drop the RLS policies and disable RLS on the app tables. The server now
--      scopes every query to the session's user id.
--   6. Revoke all table privileges from Supabase's anon/authenticated roles
--      (when those roles exist) so the Supabase Data API can't reach any table
--      once RLS is off.
--   7. Verify nothing in schema public references the auth schema (foreign
--      key, policy, function, trigger, view, dependency); raise if anything does.
--
-- Dry run: set phyt.dry_run = 'on' in the same transaction first, e.g.
--   begin; select set_config('phyt.dry_run', 'on', true); \i 006_better_auth.sql; rollback;
-- It reports counts and writes nothing. Results are emitted as a NOTICE whose
-- text starts with 'phyt-006 ' followed by JSON (scripts/run-migration-006.mjs
-- reads it).
-- =============================================================================

do $migration$
declare
  dry_run boolean := coalesce(current_setting('phyt.dry_run', true), '') = 'on';
  app_tables text[] := array['contacts', 'tracker_state', 'tracker_days', 'feedback_submissions'];
  auth_tables text[] := array['user', 'session', 'account', 'verification', 'rateLimit'];
  src_users bigint := 0;
  src_credentials bigint := 0;
  copied_users bigint := 0;
  copied_credentials bigint := 0;
  inserted_users bigint := 0;
  inserted_credentials bigint := 0;
  fk record;
  pol record;
  t text;
  r text;
  refs jsonb;
  report jsonb;
begin
  if to_regclass('auth.users') is null then
    raise exception 'phyt-006: auth.users not found; nothing to migrate from';
  end if;

  select count(*) into src_users from auth.users;
  select count(*) into src_credentials
    from auth.users u
   where u.encrypted_password is not null and u.encrypted_password <> ''
     and exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'email');

  -- ---------------------------------------------------------------- dry run
  if dry_run then
    if to_regclass('public."user"') is not null then
      execute 'select count(*) from auth.users u where exists (select 1 from public."user" x where x.id = u.id)'
        into copied_users;
    end if;
    if to_regclass('public.account') is not null then
      execute $q$select count(*) from public.account a
                  where a."providerId" = 'credential'
                    and exists (select 1 from auth.users u where u.id = a."userId")$q$
        into copied_credentials;
    end if;

    report := jsonb_build_object(
      'mode', 'dry-run',
      'auth_users', src_users,
      'auth_email_credentials', src_credentials,
      'users_unconfirmed', (select count(*) from auth.users where email_confirmed_at is null),
      'users_without_email', (select count(*) from auth.users where email is null),
      'users_already_copied', copied_users,
      'credentials_already_copied', copied_credentials,
      'users_to_copy', src_users - copied_users,
      'credentials_to_copy', src_credentials - copied_credentials,
      'fks_to_repoint', (select coalesce(jsonb_agg(conrelid::regclass::text || '.' || conname), '[]')
                           from pg_constraint
                          where contype = 'f' and confrelid = 'auth.users'::regclass
                            and connamespace = 'public'::regnamespace),
      'policies_to_drop', (select count(*) from pg_policies where schemaname = 'public'),
      'tables_with_rls', (select coalesce(jsonb_agg(relname), '[]') from pg_class
                           where relnamespace = 'public'::regnamespace and relkind = 'r' and relrowsecurity)
    );
    raise notice 'phyt-006 %', report;
    return;
  end if;

  -- ------------------------------------------------- 1. Better Auth tables
  create table if not exists public."user" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text not null,
    "email" text not null unique,
    "emailVerified" boolean not null,
    "image" text,
    "createdAt" timestamptz default current_timestamp not null,
    "updatedAt" timestamptz default current_timestamp not null
  );

  create table if not exists public."session" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "expiresAt" timestamptz not null,
    "token" text not null unique,
    "createdAt" timestamptz default current_timestamp not null,
    "updatedAt" timestamptz not null,
    "ipAddress" text,
    "userAgent" text,
    "userId" uuid not null references public."user" ("id") on delete cascade
  );

  create table if not exists public."account" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "accountId" text not null,
    "providerId" text not null,
    "userId" uuid not null references public."user" ("id") on delete cascade,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamptz,
    "refreshTokenExpiresAt" timestamptz,
    "scope" text,
    "password" text,
    "createdAt" timestamptz default current_timestamp not null,
    "updatedAt" timestamptz not null
  );

  create table if not exists public."verification" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "identifier" text not null,
    "value" text not null,
    "expiresAt" timestamptz not null,
    "createdAt" timestamptz default current_timestamp not null,
    "updatedAt" timestamptz default current_timestamp not null
  );

  create table if not exists public."rateLimit" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "key" text not null unique,
    "count" integer not null,
    "lastRequest" bigint not null
  );

  create index if not exists "session_userId_idx" on public."session" ("userId");
  create index if not exists "account_userId_idx" on public."account" ("userId");
  create index if not exists "verification_identifier_idx" on public."verification" ("identifier");

  -- ----------------------------------------------------- 2. copy users
  insert into public."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
  select u.id,
         coalesce(
           nullif(trim(concat_ws(' ', u.raw_user_meta_data ->> 'first_name',
                                      u.raw_user_meta_data ->> 'last_name')), ''),
           u.email),
         lower(u.email),
         u.email_confirmed_at is not null,
         coalesce(u.created_at, now()),
         coalesce(u.updated_at, u.created_at, now())
    from auth.users u
   where u.email is not null
     and not exists (select 1 from public."user" x where x.id = u.id)
  on conflict do nothing;
  get diagnostics inserted_users = row_count;

  insert into public."account" ("accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
  select u.id::text, 'credential', u.id, u.encrypted_password,
         coalesce(u.created_at, now()), coalesce(u.updated_at, u.created_at, now())
    from auth.users u
   where u.encrypted_password is not null and u.encrypted_password <> ''
     and exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'email')
     and exists (select 1 from public."user" x where x.id = u.id)
     and not exists (select 1 from public."account" a
                      where a."userId" = u.id and a."providerId" = 'credential');
  get diagnostics inserted_credentials = row_count;

  -- --------------------------------------------------- 3. count guard
  select count(*) into copied_users
    from auth.users u where exists (select 1 from public."user" x where x.id = u.id);
  select count(*) into copied_credentials
    from public."account" a
   where a."providerId" = 'credential'
     and exists (select 1 from auth.users u where u.id = a."userId");

  if copied_users <> src_users or copied_credentials <> src_credentials then
    raise exception 'phyt-006: count mismatch, refusing to continue (auth.users=%, users copied=%, email credentials=%, credentials copied=%)',
      src_users, copied_users, src_credentials, copied_credentials;
  end if;

  -- ------------------------------------------------- 4. repoint FKs
  for fk in
    select c.conname,
           c.conrelid::regclass as tbl,
           (select string_agg(quote_ident(a.attname), ', ' order by k.ord)
              from unnest(c.conkey) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as cols
      from pg_constraint c
     where c.contype = 'f'
       and c.confrelid = 'auth.users'::regclass
       and c.connamespace = 'public'::regnamespace
  loop
    execute format('alter table %s drop constraint %I', fk.tbl, fk.conname);
    execute format('alter table %s add constraint %I foreign key (%s) references public."user" ("id") on delete cascade',
                   fk.tbl, fk.conname, fk.cols);
  end loop;

  -- ------------------------------------- 5. drop policies, disable RLS
  for pol in select schemaname, tablename, policyname from pg_policies where schemaname = 'public'
  loop
    execute format('drop policy %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  end loop;

  foreach t in array app_tables loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('alter table public.%I disable row level security', t);
    end if;
  end loop;

  -- ------------------------- 6. lock the Supabase Data API out of every table
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      foreach t in array app_tables || auth_tables loop
        if to_regclass(format('public.%I', t)) is not null then
          execute format('revoke all on table public.%I from %I', t, r);
        end if;
      end loop;
    end if;
  end loop;

  -- ------------------------------------------ 7. no references to auth.*
  select coalesce(jsonb_agg(x), '[]') into refs from (
    select 'foreign_key' as kind, conrelid::regclass::text || '.' || conname as name
      from pg_constraint
     where contype = 'f' and connamespace = 'public'::regnamespace
       and confrelid in (select oid from pg_class where relnamespace = 'auth'::regnamespace)
    union all
    select 'policy', tablename || '.' || policyname from pg_policies
     where schemaname = 'public' and (coalesce(qual, '') ~* 'auth\.' or coalesce(with_check, '') ~* 'auth\.')
    union all
    select 'function', p.oid::regprocedure::text from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosrc ~* 'auth\.'
    union all
    select 'trigger', tg.tgrelid::regclass::text || '.' || tg.tgname from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid
      join pg_proc p on p.oid = tg.tgfoid
     where not tg.tgisinternal
       and (c.relnamespace = 'public'::regnamespace and p.pronamespace = 'auth'::regnamespace
         or c.relnamespace = 'auth'::regnamespace and p.pronamespace = 'public'::regnamespace)
    union all
    select 'view', schemaname || '.' || viewname from pg_views
     where schemaname = 'public' and definition ~* 'auth\.'
    union all
    select 'dependency', d.objid::regclass::text || ' -> ' || d.refobjid::regclass::text
      from pg_depend d
     where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
       and d.objid in (select oid from pg_class where relnamespace = 'public'::regnamespace)
       and d.refobjid in (select oid from pg_class where relnamespace = 'auth'::regnamespace)
  ) x;

  if jsonb_array_length(refs) > 0 then
    raise exception 'phyt-006: objects in schema public still reference auth: %', refs;
  end if;

  report := jsonb_build_object(
    'mode', 'apply',
    'auth_users', src_users,
    'auth_email_credentials', src_credentials,
    'users_copied_this_run', inserted_users,
    'credentials_copied_this_run', inserted_credentials,
    'users_present', copied_users,
    'credentials_present', copied_credentials,
    'auth_references_in_public', refs
  );
  raise notice 'phyt-006 %', report;
end
$migration$;
