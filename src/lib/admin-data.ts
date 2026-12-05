import { pool } from './db';

/**
 * Cross-user reads for the admin dashboard, CSV exports and weekly digest.
 * Callers must gate on getAdminUser() (or CRON_SECRET) before calling these.
 * Timestamps are returned in the same ISO text form the pages already format.
 */

export type ContactRow = {
  user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  referral_source: string | null;
  created_at: string;
};

export type FeedbackRow = {
  id: string;
  user_id: string;
  rating: number;
  comments: string | null;
  created_at: string;
};

/** Contacts, newest first; optionally only those created at or after `since`. */
export async function listContacts(since?: Date): Promise<ContactRow[]> {
  const { rows } = await pool.query<ContactRow>(
    `select user_id, first_name, last_name, email, phone, referral_source,
            to_json(created_at) #>> '{}' as created_at
       from contacts
      where $1::timestamptz is null or created_at >= $1
      order by created_at desc`,
    [since ?? null],
  );
  return rows;
}

export async function listFeedback(): Promise<FeedbackRow[]> {
  const { rows } = await pool.query<FeedbackRow>(
    `select id, user_id, rating, comments, to_json(created_at) #>> '{}' as created_at
       from feedback_submissions
      order by created_at desc`,
  );
  return rows;
}

/** Completed-day count per user id. */
export async function completedDaysByUser(): Promise<Map<string, number>> {
  const { rows } = await pool.query<{ user_id: string; n: number }>(
    'select user_id, count(*)::int as n from tracker_days where completed group by user_id',
  );
  return new Map(rows.map((r) => [r.user_id, r.n]));
}
