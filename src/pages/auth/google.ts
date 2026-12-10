import type { APIRoute } from 'astro';
import { startGoogleLogin, safeNext } from '../../lib/auth';

export const GET: APIRoute = async ({ cookies, url, redirect }) => {
  try {
    const to = await startGoogleLogin(cookies, url.origin, safeNext(url.searchParams.get('next')));
    return redirect(to, 302);
  } catch (e) {
    console.error('Google login start failed:', e);
    return redirect('/login?error=start', 302);
  }
};
