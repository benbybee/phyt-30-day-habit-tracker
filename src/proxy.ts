import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';

const PUBLIC_PATHS = ['/', '/login', '/signup', '/forgot-password', '/reset-password'];

export async function proxy(request: NextRequest) {
  // Full session check (proxy runs on Node), not just cookie presence, so a
  // stale cookie can't bounce between /login and /tracker. Pages re-check.
  // Any refreshed session cookie is passed on, keeping active users signed in.
  const { headers: authHeaders, response: session } = await auth.api.getSession({
    headers: request.headers,
    returnHeaders: true,
  });
  const user = session?.user ?? null;
  const withCookies = (res: NextResponse) => {
    for (const cookie of authHeaders.getSetCookie()) res.headers.append('set-cookie', cookie);
    return res;
  };

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) =>
    p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`),
  );

  // Not signed in + trying to access a protected route → redirect to login.
  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('next', pathname);
    return withCookies(NextResponse.redirect(url));
  }

  // Signed in + on login/signup → bounce to tracker.
  if (user && (pathname === '/login' || pathname === '/signup')) {
    const url = request.nextUrl.clone();
    url.pathname = '/tracker';
    url.search = '';
    return withCookies(NextResponse.redirect(url));
  }

  return withCookies(NextResponse.next());
}

export const config = {
  matcher: [
    // Run on every route except API routes (they handle their own auth),
    // static assets, and Next internals.
    '/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
