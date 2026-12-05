import { NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/session';
import { listContacts, listFeedback, type ContactRow } from '@/lib/admin-data';
import { toCsv, csvFilename } from '@/lib/csv';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await getAdminUser())) {
    return new NextResponse('Not found', { status: 404 });
  }

  const [feedback, contacts] = await Promise.all([listFeedback(), listContacts()]);
  const contactById = new Map<string, ContactRow>();
  for (const c of contacts) contactById.set(c.user_id, c);

  const headers = [
    'rating',
    'comments',
    'first_name',
    'last_name',
    'email',
    'submitted_at',
    'feedback_id',
    'user_id',
  ];

  const rows = feedback.map((f) => {
    const c = contactById.get(f.user_id);
    return [
      f.rating,
      f.comments,
      c?.first_name ?? '',
      c?.last_name ?? '',
      c?.email ?? '',
      f.created_at,
      f.id,
      f.user_id,
    ];
  });

  const csv = toCsv(headers, rows);

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${csvFilename('phyt-feedback')}"`,
      'Cache-Control': 'no-store',
    },
  });
}
