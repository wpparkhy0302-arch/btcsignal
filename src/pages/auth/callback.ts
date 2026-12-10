import type { APIRoute } from 'astro';
import { finishGoogleLogin, ensureMember, safeNext } from '../../lib/auth';
import { CONSENT_VERSION } from '../../lib/db';

export const GET: APIRoute = async ({ cookies, url, redirect }) => {
  const code = url.searchParams.get('code');
  const next = safeNext(url.searchParams.get('next'));
  if (!code) return redirect('/login?error=cancel', 302);
  try {
    const user = await finishGoogleLogin(cookies, code);
    const member = await ensureMember({
      id: user.id,
      email: String(user.email).toLowerCase(),
      name: user.user_metadata?.full_name || user.user_metadata?.name || null,
    });
    if (member?.consent_version !== CONSENT_VERSION) {
      return redirect(`/consent?next=${encodeURIComponent(next)}`, 302);
    }
    if (!member?.onboarded_at) return redirect(`/onboarding?next=${encodeURIComponent(next)}`, 302);
    return redirect(next, 302);
  } catch (e) {
    console.error('Google login callback failed:', e);
    return redirect('/login?error=callback', 302);
  }
};
