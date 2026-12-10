import type { APIRoute } from 'astro';
import { getUser, ensureMember, json } from '../../lib/auth';
import { db, grantMonths } from '../../lib/db';

// 이용권 코드 사용 (이벤트·경품용). 한 코드는 한 번만.
export const POST: APIRoute = async ({ cookies, request }) => {
  const user = await getUser(cookies);
  if (!user) return json({ ok: false, msg: 'Please sign in first.' }, 401);
  const { code } = await request.json().catch(() => ({}));
  const c = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{6,40}$/.test(c)) return json({ ok: false, msg: 'Invalid code.' }, 400);

  await ensureMember(user);
  // 먼저 "사용됨"으로 표시해서 동시에 두 번 쓰는 것을 막음
  const { data: claimed } = await db.from('redeem_codes')
    .update({ used_by: user.id, used_email: user.email, used_at: new Date().toISOString() })
    .eq('code', c).is('used_at', null)
    .select('months').maybeSingle();

  if (!claimed) {
    const { data: exists } = await db.from('redeem_codes').select('code').eq('code', c).maybeSingle();
    return json({ ok: false, msg: exists ? 'This code has already been used.' : 'Code not found.' }, 400);
  }
  const expires_at = await grantMonths(user.id, claimed.months, `${claimed.months}month`, 'code');
  return json({ ok: true, months: claimed.months, expires_at });
};
