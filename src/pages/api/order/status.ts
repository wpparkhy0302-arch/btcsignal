import type { APIRoute } from 'astro';
import { getUser, json } from '../../../lib/auth';
import { db } from '../../../lib/db';

// 결제 완료 페이지에서 확인: 내 주문이 결제 처리됐는지
export const GET: APIRoute = async ({ cookies, url }) => {
  const user = await getUser(cookies);
  if (!user) return json({ ok: false, status: 'login' }, 401);
  const order = url.searchParams.get('order') || '';
  const { data } = await db.from('orders').select('paid_at, plan, user_id').eq('order_id', order).maybeSingle();
  if (!data || data.user_id !== user.id) return json({ ok: false, status: 'not_found' }, 404);
  if (!data.paid_at) return json({ ok: true, status: 'pending' });
  const { data: m } = await db.from('members').select('expires_at').eq('user_id', user.id).maybeSingle();
  return json({ ok: true, status: 'paid', plan: data.plan, expires_at: m?.expires_at });
};
