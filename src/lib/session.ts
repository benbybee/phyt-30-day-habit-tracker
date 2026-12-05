import { headers } from 'next/headers';
import { auth } from './auth';
import { isAdminEmail } from './admin';

/** The signed-in user from the request's session cookie, or null. */
export async function getSessionUser() {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user ?? null;
}

/** The signed-in user, only if their email is in ADMIN_EMAILS. */
export async function getAdminUser() {
  const user = await getSessionUser();
  return user && isAdminEmail(user.email) ? user : null;
}
