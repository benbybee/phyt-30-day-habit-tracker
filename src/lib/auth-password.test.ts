// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './auth';

// Produced by an independent bcrypt implementation (Python `bcrypt`, prefix 2a,
// cost 10) — the same $2a$10$ format Supabase Auth stores in encrypted_password.
const SUPABASE_HASH = '$2a$10$CPahpjTQbDz4YAL43hxnBuxZO/icNTD6LTw1WbLTGKFSn5H9UvF1m';

describe('password hashing (Supabase-compatible bcrypt)', () => {
  it('verifies the right password against a Supabase $2a$10$ hash', async () => {
    expect(await verifyPassword({ hash: SUPABASE_HASH, password: 'correct-horse-battery' })).toBe(true);
  });

  it('rejects a wrong password', async () => {
    expect(await verifyPassword({ hash: SUPABASE_HASH, password: 'correct-horse-batterY' })).toBe(false);
    expect(await verifyPassword({ hash: SUPABASE_HASH, password: '' })).toBe(false);
  });

  it('hashes new passwords as bcrypt cost 10 that verify', async () => {
    const hash = await hashPassword('new-password-123');
    expect(hash).toMatch(/^\$2[ab]\$10\$/);
    expect(await verifyPassword({ hash, password: 'new-password-123' })).toBe(true);
  });
});
