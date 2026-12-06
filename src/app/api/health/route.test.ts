// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GET, dynamic } from './route';

describe('GET /api/health', () => {
  it('returns 200 { ok: true }, uncached', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(dynamic).toBe('force-dynamic');
  });

  it('imports nothing from the app', () => {
    const src = readFileSync(path.join(__dirname, 'route.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"](@\/|\.)/);
  });
});
