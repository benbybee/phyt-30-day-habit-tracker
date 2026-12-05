import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import bcrypt from 'bcryptjs';
import { pool } from './db';
import { sendAuthEmail } from './auth-emails';

/**
 * bcrypt, cost 10 — the same format Supabase Auth stored ($2a$10$…), so users
 * migrated from auth.users sign in with their existing passwords.
 */
export const hashPassword = (password: string) => bcrypt.hash(password, 10);
export const verifyPassword = ({ hash, password }: { hash: string; password: string }) =>
  bcrypt.compare(password, hash);

// Production pins BETTER_AUTH_URL; preview deployments fall back to their own URL.
const baseURL =
  process.env.BETTER_AUTH_URL ??
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined);

export const auth = betterAuth({
  appName: 'Balance of Nature Daily Tracker',
  baseURL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: pool,
  advanced: {
    database: { generateId: 'uuid' },
  },
  // On in production (Better Auth's default). Stored in Postgres so limits hold
  // across serverless instances. Applies to requests through auth.handler.
  rateLimit: { storage: 'database' },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    requireEmailVerification: true,
    password: { hash: hashPassword, verify: verifyPassword },
    // ponytail: emails are awaited rather than backgrounded. Signup already
    // reveals whether an address exists, so the timing difference leaks nothing new.
    sendResetPassword: async ({ user, url }) => sendAuthEmail('reset', user.email, url),
    revokeSessionsOnPasswordReset: true,
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => sendAuthEmail('confirm', user.email, url),
  },
  // Reset/verification tokens are stored hashed, so a database read can't use them.
  verification: { storeIdentifier: 'hashed' },
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;
