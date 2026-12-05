import { NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/session';
import { completedDaysByUser, listContacts } from '@/lib/admin-data';
import { toCsv, csvFilename } from '@/lib/csv';
import { labelForSource, promoCodeForSource } from '@/lib/config';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await getAdminUser())) {
    return new NextResponse('Not found', { status: 404 });
  }

  const [contacts, completedByUser] = await Promise.all([listContacts(), completedDaysByUser()]);

  const headers = [
    'first_name',
    'last_name',
    'email',
    'phone',
    'connection_source',
    'promo_code',
    'days_completed',
    'signed_up_at',
    'user_id',
  ];

  const rows = contacts.map((c) => [
    c.first_name,
    c.last_name,
    c.email,
    c.phone,
    labelForSource(c.referral_source),
    promoCodeForSource(c.referral_source),
    completedByUser.get(c.user_id) ?? 0,
    c.created_at,
    c.user_id,
  ]);

  const csv = toCsv(headers, rows);

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${csvFilename('phyt-signups')}"`,
      'Cache-Control': 'no-store',
    },
  });
}
