import { pool } from './db';
import { createInitialDays, emptySnapshot, type DayState, type TrackerSnapshot } from './state';
import { TOTAL_DAYS } from './config';

/**
 * Server-only data access for tracker_state / tracker_days / contacts /
 * feedback_submissions. Every function takes the user id from the caller,
 * which must be the id of the server-verified session, never client input.
 */

type DbDay = {
  day_number: number;
  fruits: boolean;
  veggies: boolean;
  fiber_spice: boolean;
  other: boolean;
  completed: boolean;
  completed_at: Date | null;
};

type DbState = {
  other_label: string;
  fiber_spice_enabled: boolean;
  reward_unlocked: boolean;
  reward_claimed_at: Date | null;
  reward_dismissed: boolean;
};

export type StateFields = Pick<
  TrackerSnapshot,
  'otherLabel' | 'fiberSpiceEnabled' | 'rewardUnlocked' | 'rewardClaimedAt' | 'rewardDismissed'
>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Load tracker_state + tracker_days for a user, with sane defaults. */
export async function loadSnapshot(userId: string): Promise<TrackerSnapshot> {
  const [stateRes, daysRes] = await Promise.all([
    pool.query<DbState>(
      `select other_label, fiber_spice_enabled, reward_unlocked, reward_claimed_at, reward_dismissed
         from tracker_state where user_id = $1`,
      [userId],
    ),
    pool.query<DbDay>(
      `select day_number, fruits, veggies, fiber_spice, other, completed, completed_at
         from tracker_days where user_id = $1 order by day_number`,
      [userId],
    ),
  ]);

  const empty = emptySnapshot();
  const days = createInitialDays();
  const rowsByDay = new Map(daysRes.rows.map((r) => [r.day_number, r]));
  for (let i = 0; i < days.length; i++) {
    const r = rowsByDay.get(days[i].dayNumber);
    if (r) {
      days[i] = {
        dayNumber: r.day_number,
        fruits: r.fruits,
        veggies: r.veggies,
        fiberSpice: r.fiber_spice,
        other: r.other,
        completed: r.completed,
        completedAt: iso(r.completed_at),
      };
    }
  }

  const state = stateRes.rows[0];
  return {
    days,
    otherLabel: state?.other_label ?? empty.otherLabel,
    fiberSpiceEnabled: state?.fiber_spice_enabled ?? empty.fiberSpiceEnabled,
    rewardUnlocked: state?.reward_unlocked ?? empty.rewardUnlocked,
    rewardClaimedAt: iso(state?.reward_claimed_at ?? null) ?? empty.rewardClaimedAt,
    rewardDismissed: state?.reward_dismissed ?? empty.rewardDismissed,
  };
}

/** Upsert day rows for a user (one statement, values passed as arrays). */
export async function saveDays(userId: string, days: DayState[]): Promise<void> {
  if (days.length === 0) return;
  await pool.query(
    `insert into tracker_days (user_id, day_number, fruits, veggies, fiber_spice, other, completed, completed_at)
     select $1, d.*
       from unnest($2::int[], $3::bool[], $4::bool[], $5::bool[], $6::bool[], $7::bool[], $8::timestamptz[])
         as d(day_number, fruits, veggies, fiber_spice, other, completed, completed_at)
     on conflict (user_id, day_number) do update set
       fruits = excluded.fruits, veggies = excluded.veggies, fiber_spice = excluded.fiber_spice,
       other = excluded.other, completed = excluded.completed, completed_at = excluded.completed_at`,
    [
      userId,
      days.map((d) => d.dayNumber),
      days.map((d) => d.fruits),
      days.map((d) => d.veggies),
      days.map((d) => d.fiberSpice),
      days.map((d) => d.other),
      days.map((d) => d.completed),
      days.map((d) => d.completedAt),
    ],
  );
}

/** Upsert the user's tracker_state row. */
export async function saveState(userId: string, s: StateFields): Promise<void> {
  await pool.query(
    `insert into tracker_state (user_id, other_label, fiber_spice_enabled, reward_unlocked, reward_claimed_at, reward_dismissed)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (user_id) do update set
       other_label = excluded.other_label, fiber_spice_enabled = excluded.fiber_spice_enabled,
       reward_unlocked = excluded.reward_unlocked, reward_claimed_at = excluded.reward_claimed_at,
       reward_dismissed = excluded.reward_dismissed`,
    [userId, s.otherLabel, s.fiberSpiceEnabled, s.rewardUnlocked, s.rewardClaimedAt, s.rewardDismissed],
  );
}

/**
 * Wipe day data for the user. Settings (otherLabel, fiberSpiceEnabled) are
 * preserved across resets so the user doesn't lose their personalization.
 */
export async function clearTracker(
  userId: string,
  preserve: Pick<TrackerSnapshot, 'otherLabel' | 'fiberSpiceEnabled'>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from tracker_days where user_id = $1', [userId]);
    await client.query(
      `insert into tracker_state (user_id, other_label, fiber_spice_enabled, reward_unlocked, reward_claimed_at, reward_dismissed)
       values ($1, $2, $3, false, null, false)
       on conflict (user_id) do update set
         other_label = excluded.other_label, fiber_spice_enabled = excluded.fiber_spice_enabled,
         reward_unlocked = false, reward_claimed_at = null, reward_dismissed = false`,
      [userId, preserve.otherLabel, preserve.fiberSpiceEnabled],
    );
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** The contact fields the tracker page needs. */
export async function loadContact(userId: string) {
  const { rows } = await pool.query<{ first_name: string; referral_source: string | null }>(
    'select first_name, referral_source from contacts where user_id = $1',
    [userId],
  );
  return rows[0] ?? null;
}

export async function insertFeedback(userId: string, rating: number, comments: string | null) {
  await pool.query(
    'insert into feedback_submissions (user_id, rating, comments) values ($1, $2, $3)',
    [userId, rating, comments],
  );
}

export { TOTAL_DAYS };
