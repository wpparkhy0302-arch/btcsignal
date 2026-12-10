import { createClient } from '@supabase/supabase-js';
import type { AstroCookies } from 'astro';
import { db, isAdminEmail } from './db';

// 구글 로그인(Supabase Auth, PKCE)을 서버에서 처리. 토큰은 httpOnly 쿠키에만 둠.
const AT = 'sb_at', RT = 'sb_rt', CV = 'sb_pkce';
const secure = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' };

function authClient(store: Record<string, string> = {}) {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = v; },
        removeItem: (k: string) => { delete store[k]; },
      },
    },
  });
}

export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/analyzer';
}

export async function startGoogleLogin(cookies: AstroCookies, origin: string, next: string): Promise<string> {
  const store: Record<string, string> = {};
  const { data, error } = await authClient(store).auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(safeNext(next))}`,
      skipBrowserRedirect: true,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error || !data?.url) throw new Error(error?.message || 'OAuth URL failed');
  cookies.set(CV, JSON.stringify(store), { ...secure, maxAge: 600 });
  return data.url;
}

function setSession(cookies: AstroCookies, s: { access_token: string; refresh_token: string; expires_in?: number }) {
  cookies.set(AT, s.access_token, { ...secure, maxAge: (s.expires_in ?? 3600) });
  cookies.set(RT, s.refresh_token, { ...secure, maxAge: 60 * 60 * 24 * 30 });
}

export async function finishGoogleLogin(cookies: AstroCookies, code: string) {
  let store: Record<string, string> = {};
  try { store = JSON.parse(cookies.get(CV)?.value || '{}'); } catch {}
  cookies.delete(CV, { path: '/' });
  const { data, error } = await authClient(store).auth.exchangeCodeForSession(code);
  if (error || !data?.session) throw new Error(error?.message || 'Login failed');
  setSession(cookies, data.session);
  return data.user;
}

export function logout(cookies: AstroCookies) {
  cookies.delete(AT, { path: '/' });
  cookies.delete(RT, { path: '/' });
}

export type SessionUser = { id: string; email: string; name: string | null };

// 현재 로그인 사용자 (만료된 토큰은 리프레시 토큰으로 자동 갱신)
export async function getUser(cookies: AstroCookies): Promise<SessionUser | null> {
  const at = cookies.get(AT)?.value;
  if (at) {
    const { data } = await db.auth.getUser(at);
    if (data?.user?.email) return toUser(data.user);
  }
  const rt = cookies.get(RT)?.value;
  if (!rt) return null;
  const { data, error } = await authClient().auth.refreshSession({ refresh_token: rt });
  if (error || !data?.session || !data.user?.email) { logout(cookies); return null; }
  setSession(cookies, data.session);
  return toUser(data.user);
}

function toUser(u: any): SessionUser {
  return { id: u.id, email: String(u.email).toLowerCase(), name: u.user_metadata?.full_name || u.user_metadata?.name || null };
}

// 회원 행 생성/갱신 + 관리자가 미리 지급해둔 이용권 적용
export async function ensureMember(user: SessionUser) {
  const { data: existing } = await db.from('members').select('*').eq('user_id', user.id).maybeSingle();
  if (!existing) {
    await db.from('members').insert({ user_id: user.id, email: user.email, name: user.name, last_seen_at: new Date().toISOString() });
  } else {
    await db.from('members').update({ last_seen_at: new Date().toISOString(), email: user.email }).eq('user_id', user.id);
  }
  const { data: pending } = await db.from('pending_grants').select('*').eq('email', user.email);
  if (pending?.length) {
    const { grantMonths } = await import('./db');
    for (const g of pending) {
      await grantMonths(user.id, g.months, g.plan || `${g.months}month`, 'admin');
      await db.from('pending_grants').delete().eq('id', g.id);
    }
  }
  const { data: member } = await db.from('members').select('*').eq('user_id', user.id).maybeSingle();
  return member;
}

export async function getMe(cookies: AstroCookies) {
  const user = await getUser(cookies);
  if (!user) return null;
  const [{ data: member }, admin] = await Promise.all([
    db.from('members').select('*').eq('user_id', user.id).maybeSingle(),
    isAdminEmail(user.email),
  ]);
  return { user, member, admin };
}

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
