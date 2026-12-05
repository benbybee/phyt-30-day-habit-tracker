import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/session';
import { loadContact, loadSnapshot } from '@/lib/tracker-repo';
import { promoCodeForSource } from '@/lib/config';
import TrackerClient from './TrackerClient';

export default async function TrackerPage() {
  const user = await getSessionUser();

  // Safety net: proxy.ts also enforces auth, but never trust a single layer.
  if (!user) redirect('/login');

  const [snapshot, contact] = await Promise.all([loadSnapshot(user.id), loadContact(user.id)]);

  return (
    <TrackerClient
      userEmail={user.email}
      firstName={contact?.first_name ?? undefined}
      promoCode={promoCodeForSource(contact?.referral_source)}
      initialSnapshot={snapshot}
    />
  );
}
