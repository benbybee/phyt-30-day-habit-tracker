// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('@/lib/db', () => ({ pool: { query } }));

const { GET } = await import('./route');

describe('GET /api/health', () => {
  it('returns 200 { ok: true } after SELECT 1 succeeds', async () => {
    query.mockImplementation(async () => ({ rows: [{ '?column?': 1 }] }));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(query).toHaveBeenCalledWith('select 1');
  });

  it('returns 503 when the database query fails', async () => {
    query.mockImplementation(() => Promise.reject(new Error('connection refused')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });
});
