'use server';

import { auth } from '@/lib/auth';
import { authErrorMessage, authRequest } from '@/lib/auth-request';
import { pool } from '@/lib/db';
import { isReferralSourceKey, labelForSource } from '@/lib/config';
import { syncMarketingOptIn } from '@/lib/klaviyo';

type ActionResult =
  | { ok: true; needsConfirmation?: boolean }
  | { ok: false; error: string };

const UNVERIFIED =
  "Please confirm your email first. We've sent you a new confirmation link.";

export async function signIn(formData: FormData): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const password = String(formData.get('password') ?? '');
  if (!email) return { ok: false, error: 'Email is required.' };
  if (!password) return { ok: false, error: 'Password is required.' };

  // callbackURL is where the confirmation link (re-sent to unverified users) lands.
  const res = await authRequest('/sign-in/email', { email, password, callbackURL: '/tracker' });
  if (res.ok) return { ok: true };
  if (res.data?.code === 'EMAIL_NOT_VERIFIED') return { ok: false, error: UNVERIFIED };
  return { ok: false, error: authErrorMessage(res, 'Invalid email or password.') };
}

export async function signUp(formData: FormData): Promise<ActionResult> {
  const firstName = String(formData.get('firstName') ?? '').trim();
  const lastName = String(formData.get('lastName') ?? '').trim();
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  const phone = String(formData.get('phone') ?? '').trim() || null;
  const password = String(formData.get('password') ?? '');
  const rawSource = String(formData.get('referralSource') ?? '').trim();
  // Only persist a known channel key; anything else is dropped to null.
  const referralSource = isReferralSourceKey(rawSource) ? rawSource : null;
  // Unchecked checkboxes submit nothing; only an explicit "true" is consent.
  const marketingOptIn = String(formData.get('marketingOptIn') ?? '') === 'true';
  // SMS consent: the acknowledgement checkbox inside the SMS opt-in section.
  const smsConsent = String(formData.get('smsConsent') ?? '') === 'true';

  if (!firstName) return { ok: false, error: 'First name is required.' };
  if (!lastName) return { ok: false, error: 'Last name is required.' };
  if (!email) return { ok: false, error: 'Email is required.' };
  if (password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters.' };
  }

  const res = await authRequest('/sign-up/email', {
    email,
    password,
    name: `${firstName} ${lastName}`,
    callbackURL: '/tracker',
  });
  if (!res.ok) return { ok: false, error: authErrorMessage(res, 'Could not create your account.') };

  // Persist the contact record straight away; no session exists until the
  // user confirms their email, so this runs with the id Better Auth returned.
  const userId = (res.data?.user as { id?: string } | undefined)?.id;
  if (userId) {
    try {
      const now = new Date().toISOString();
      await pool.query(
        `insert into contacts (user_id, first_name, last_name, email, phone, referral_source,
                               marketing_opt_in, marketing_opt_in_at, sms_opt_in, sms_opt_in_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (user_id) do update set
           first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email,
           phone = excluded.phone, referral_source = excluded.referral_source,
           marketing_opt_in = excluded.marketing_opt_in, marketing_opt_in_at = excluded.marketing_opt_in_at,
           sms_opt_in = excluded.sms_opt_in, sms_opt_in_at = excluded.sms_opt_in_at`,
        [
          userId, firstName, lastName, email, phone, referralSource,
          marketingOptIn, marketingOptIn ? now : null, smsConsent, smsConsent ? now : null,
        ],
      );
    } catch (err) {
      console.error('[signup] contact upsert failed', err);
    }
  }

  // Mirror the consent to Klaviyo (upsert profile + subscribe to the Master
  // List). Awaited so it completes before the serverless function returns, but
  // it never throws — the durable record is already in Postgres above.
  if (marketingOptIn || smsConsent) {
    await syncMarketingOptIn({
      email,
      firstName,
      lastName,
      phone,
      referralSource: labelForSource(referralSource) || null,
      emailConsent: marketingOptIn,
      smsConsent,
    });
  }

  // Email confirmation is required, so sign-up returns no session token; the
  // confirmation link signs the user in and lands them on /tracker.
  if (!res.data?.token) return { ok: true, needsConfirmation: true };
  return { ok: true };
}

export async function requestPasswordReset(formData: FormData): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  if (!email) return { ok: false, error: 'Email is required.' };

  const res = await authRequest('/request-password-reset', { email, redirectTo: '/reset-password' });
  if (res.status === 429) return { ok: false, error: authErrorMessage(res, '') };

  // Don't leak whether the address exists — report success regardless.
  if (!res.ok) console.error('[requestPasswordReset]', res.status, res.data?.message);
  return { ok: true };
}

export async function updatePassword(formData: FormData): Promise<ActionResult> {
  const password = String(formData.get('password') ?? '');
  const token = String(formData.get('token') ?? '');
  const expired = { ok: false as const, error: 'Your reset link has expired. Please request a new one.' };
  if (password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters.' };
  }
  if (!token) return expired;

  // Resolve whose token this is before it's consumed, so we can sign them in
  // afterwards (the old flow landed users on /tracker signed in).
  const ctx = await auth.$context;
  const verification = await ctx.internalAdapter.findVerificationValue(`reset-password:${token}`);
  const user =
    verification && verification.expiresAt > new Date()
      ? await ctx.internalAdapter.findUserById(verification.value)
      : null;
  if (!user) return expired;

  const res = await authRequest('/reset-password', { newPassword: password, token });
  if (!res.ok) {
    return res.status === 429 ? { ok: false, error: authErrorMessage(res, '') } : expired;
  }

  const signedIn = await authRequest('/sign-in/email', { email: user.email, password });
  if (!signedIn.ok) console.error('[updatePassword] sign-in after reset failed', signedIn.status);
  return { ok: true };
}

export async function signOut() {
  await authRequest('/sign-out', {});
}
