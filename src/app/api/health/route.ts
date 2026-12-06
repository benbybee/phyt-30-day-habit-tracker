import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Liveness check for the host's deploy health gate. Answers on its own: no
 * database, no app imports. No auth.
 */
export function GET() {
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
