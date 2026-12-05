// Runs supabase/migrations/006_better_auth.sql against DATABASE_URL.
//
//   node scripts/run-migration-006.mjs            production build step: runs only
//                                                  when VERCEL_ENV === 'production'
//                                                  (dry run first, then the real run)
//   node scripts/run-migration-006.mjs --dry-run  read-only count report, any env
//
// The real run is one atomic statement; on any error (including the count
// guard) Postgres rolls it back and this exits 1, which fails the deploy so the
// previous deployment stays live.
//
// ponytail: a one-migration runner. Grid takes over migrations after step B.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const SQL_PATH = fileURLToPath(new URL('../supabase/migrations/006_better_auth.sql', import.meta.url));

/** Run the migration once. Returns the parsed 'phyt-006' report. */
export async function runMigration006({ connectionString, dryRun }) {
  const sql = await readFile(SQL_PATH, 'utf8');
  const client = new pg.Client({ connectionString });
  let report = null;
  client.on('notice', (msg) => {
    if (msg.message?.startsWith('phyt-006 ')) report = JSON.parse(msg.message.slice(9));
  });
  await client.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('phyt.dry_run', $1, true)", [dryRun ? 'on' : 'off']);
    await client.query(sql);
    await client.query(dryRun ? 'rollback' : 'commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
  if (!report) throw new Error('phyt-006: migration finished without a report');
  return report;
}

async function main() {
  const dryRunOnly = process.argv.includes('--dry-run');
  const env = process.env.VERCEL_ENV;
  if (!dryRunOnly && env !== 'production') {
    console.log(`[migration 006] skipped: VERCEL_ENV=${env ?? '(unset)'}; runs on production deploys only`);
    return;
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('[migration 006] DATABASE_URL is not set');

  const dry = await runMigration006({ connectionString, dryRun: true });
  console.log('[migration 006] dry run:', JSON.stringify(dry));
  if (dryRunOnly) return;

  const applied = await runMigration006({ connectionString, dryRun: false });
  console.log('[migration 006] applied:', JSON.stringify(applied));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('[migration 006] FAILED:', err.message);
    process.exit(1);
  });
}
