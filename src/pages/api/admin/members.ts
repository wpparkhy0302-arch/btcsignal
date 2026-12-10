import type { APIRoute } from 'astro';
import { randomBytes } from 'crypto';
import { json } from '../../../lib/auth';
import { db, grantMonths, DAY_MS } from '../../../lib/db';
import { isAdminRequest } from '../../../lib/admin';

// GET: 회원·코드·대기 지급 목록 + 요약
export const GET: APIRoute = async ({ cookies }) => {
  if (!(await isAdminRequest(cookies))) return json({ ok: false }, 401);
  const [members, codes, pending, orders, admins] = await Promise.all([
    db.from('members').select('*').order('created_at', { ascending: false }).limit(2000),
    db.from('redeem_codes').select('*').order('created_at', { ascending: false }).limit(500),
    db.from('pending_grants').select('*').order('created_at', { ascending: false }),
    db.from('orders').select('user_id, amount, paid_at').not('paid_at', 'is', null).limit(5000),
    db.from('admins').select('email'),
  ]);
  return json({
    ok: true,
    members: members.data || [],
    codes: codes.data || [],
    pending: pending.data || [],
    paidOrders: orders.data || [],
    admins: (admins.data || []).map((a: any) => a.email),
  });
};

// POST: 관리 작업
export const POST: APIRoute = async ({ cookies, request }) => {
  if (!(await isAdminRequest(cookies))) return json({ ok: false }, 401);
  const b = await request.json().catch(() => ({}));
  const months = Math.max(1, Math.min(120, parseInt(b.months) || 1));
  try {
    switch (b.action) {
      case 'grant': { // 이메일에 이용권 지급 (가입 전이면 대기 목록에 저장)
        const email = String(b.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, msg: 'Invalid email' }, 400);
        const { data: m } = await db.from('members').select('user_id').eq('email', email).maybeSingle();
        if (m) {
          const expires_at = await grantMonths(m.user_id, months, `${months}month`, 'admin');
          return json({ ok: true, msg: `Extended to ${expires_at.slice(0, 10)}` });
        }
        await db.from('pending_grants').insert({ email, months, plan: `${months}month` });
        return json({ ok: true, msg: 'Not signed up yet. Will apply on first Google sign-in.' });
      }
      case 'set_expiry': {
        const expires_at = b.expires_at ? new Date(b.expires_at).toISOString() : null;
        await db.from('members').update({ expires_at }).eq('user_id', b.user_id);
        return json({ ok: true });
      }
      case 'suspend':
      case 'unsuspend':
        await db.from('members').update({ status: b.action === 'suspend' ? 'suspended' : 'active' }).eq('user_id', b.user_id);
        return json({ ok: true });
      case 'revoke': // 이용권 회수 (환불 등)
        await db.from('members').update({ expires_at: new Date(Date.now() - DAY_MS).toISOString() }).eq('user_id', b.user_id);
        return json({ ok: true });
      case 'delete_pending':
        await db.from('pending_grants').delete().eq('id', b.id);
        return json({ ok: true });
      case 'create_codes': {
        const count = Math.max(1, Math.min(100, parseInt(b.count) || 1));
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const seg = () => Array.from(randomBytes(4), x => chars[x % chars.length]).join('');
        const rows = Array.from({ length: count }, () => ({ code: `GIFT-${seg()}-${seg()}`, months, note: String(b.note || '').slice(0, 100) || null }));
        const { error } = await db.from('redeem_codes').insert(rows);
        if (error) throw new Error(error.message);
        return json({ ok: true, codes: rows.map(r => r.code) });
      }
      case 'delete_code':
        await db.from('redeem_codes').delete().eq('code', b.code).is('used_at', null);
        return json({ ok: true });
      default:
        return json({ ok: false, msg: 'Unknown action' }, 400);
    }
  } catch (e) {
    return json({ ok: false, msg: String(e) }, 500);
  }
};
