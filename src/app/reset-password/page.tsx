import ResetPasswordForm from './ResetPasswordForm';

// The emailed link goes through /api/auth/reset-password/<token>, which
// redirects here with ?token=… (valid) or ?error=INVALID_TOKEN (expired/used).
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const { token, error } = await searchParams;
  return <ResetPasswordForm token={!error && token ? token : null} />;
}
