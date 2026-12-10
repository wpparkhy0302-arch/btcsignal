import type { APIRoute } from 'astro';
import { getUser, ensureMember, json } from '../../../lib/auth';
import { db, CONSENT_VERSION } from '../../../lib/db';

export const POST: APIRoute = async ({ cookies, request }) => {
  const user = await getUser(cookies);
  if (!user) return json({ ok: false, msg: 'Please sign in.' }, 401);
  const body = await request.json().catch(() => ({}));
  if (!body.terms || !body.risk || !body.age) {
    return json({ ok: false, msg: 'Please accept all required items.' }, 400);
  }
  await ensureMember(user);
  const { error } = await db.from('members').update({
    consent_version: CONSENT_VERSION,
    consent_at: new Date().toISOString(),
    consent_marketing: !!body.marketing,
  }).eq('user_id', user.id);
  if (error) return json({ ok: false, msg: 'Could not save. Try again.' }, 500);
  return json({ ok: true });
};

// 마케팅 수신 설정만 변경 (계정 페이지)
export const PATCH: APIRoute = async ({ cookies, request }) => {
  const user = await getUser(cookies);
  if (!user) return json({ ok: false }, 401);
  const body = await request.json().catch(() => ({}));
  await db.from('members').update({ consent_marketing: !!body.marketing }).eq('user_id', user.id);
  return json({ ok: true });
};
