import { Pool } from 'pg';

/**
 * Server-only Postgres pool on DATABASE_URL. Shared by Better Auth and every
 * app query. Cached on globalThis so dev hot-reloads don't leak pools.
 * Never import this from a client component.
 */
const globalForDb = globalThis as unknown as { __phytPool?: Pool };

export const pool: Pool =
  globalForDb.__phytPool ??
  (globalForDb.__phytPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
  }));
