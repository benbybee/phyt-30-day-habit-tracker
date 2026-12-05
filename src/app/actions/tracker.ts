'use server';

import { getSessionUser } from '@/lib/session';
import { clearTracker, insertFeedback, saveDays, saveState, type StateFields } from '@/lib/tracker-repo';
import { TOTAL_DAYS } from '@/lib/config';
import type { DayState } from '@/lib/state';

/**
 * Tracker writes from the browser. Each action resolves the user from the
 * server session; the browser never supplies a user id, so a signed-in user
 * can only ever write their own rows. Inputs are validated as untrusted.
 */

type Result = { ok: true } | { ok: false; error: string };

const MAX_LABEL = 30; // matches the label input's maxLength
const MAX_COMMENTS = 5000;

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isIsoOrNull = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)));

function parseDay(v: unknown): DayState | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  if (
    !Number.isInteger(d.dayNumber) ||
    (d.dayNumber as number) < 1 ||
    (d.dayNumber as number) > TOTAL_DAYS ||
    !isBool(d.fruits) || !isBool(d.veggies) || !isBool(d.fiberSpice) ||
    !isBool(d.other) || !isBool(d.completed) || !isIsoOrNull(d.completedAt)
  ) {
    return null;
  }
  return {
    dayNumber: d.dayNumber as number,
    fruits: d.fruits,
    veggies: d.veggies,
    fiberSpice: d.fiberSpice,
    other: d.other,
    completed: d.completed,
    completedAt: d.completedAt,
  };
}

function parseLabel(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_LABEL ? v : null;
}

function parseState(v: unknown): StateFields | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  const otherLabel = parseLabel(s.otherLabel);
  if (
    otherLabel === null ||
    !isBool(s.fiberSpiceEnabled) || !isBool(s.rewardUnlocked) ||
    !isBool(s.rewardDismissed) || !isIsoOrNull(s.rewardClaimedAt)
  ) {
    return null;
  }
  return {
    otherLabel,
    fiberSpiceEnabled: s.fiberSpiceEnabled,
    rewardUnlocked: s.rewardUnlocked,
    rewardClaimedAt: s.rewardClaimedAt,
    rewardDismissed: s.rewardDismissed,
  };
}

const UNAUTHORIZED: Result = { ok: false, error: 'Not signed in.' };
const INVALID: Result = { ok: false, error: 'Invalid data.' };

export async function saveDaysAction(days: unknown): Promise<Result> {
  const user = await getSessionUser();
  if (!user) return UNAUTHORIZED;
  if (!Array.isArray(days) || days.length === 0 || days.length > TOTAL_DAYS) return INVALID;
  const parsed = days.map(parseDay);
  if (parsed.some((d) => d === null)) return INVALID;
  await saveDays(user.id, parsed as DayState[]);
  return { ok: true };
}

export async function saveStateAction(state: unknown): Promise<Result> {
  const user = await getSessionUser();
  if (!user) return UNAUTHORIZED;
  const parsed = parseState(state);
  if (!parsed) return INVALID;
  await saveState(user.id, parsed);
  return { ok: true };
}

export async function clearTrackerAction(preserve: unknown): Promise<Result> {
  const user = await getSessionUser();
  if (!user) return UNAUTHORIZED;
  const p = (preserve ?? {}) as Record<string, unknown>;
  const otherLabel = parseLabel(p.otherLabel);
  if (otherLabel === null || !isBool(p.fiberSpiceEnabled)) return INVALID;
  await clearTracker(user.id, { otherLabel, fiberSpiceEnabled: p.fiberSpiceEnabled });
  return { ok: true };
}

export async function submitFeedbackAction(rating: unknown, comments: unknown): Promise<Result> {
  const user = await getSessionUser();
  if (!user) return UNAUTHORIZED;
  if (!Number.isInteger(rating) || (rating as number) < 1 || (rating as number) > 5) return INVALID;
  if (comments !== null && (typeof comments !== 'string' || comments.length > MAX_COMMENTS)) {
    return INVALID;
  }
  const text = typeof comments === 'string' ? comments.trim() || null : null;
  await insertFeedback(user.id, rating as number, text);
  return { ok: true };
}
