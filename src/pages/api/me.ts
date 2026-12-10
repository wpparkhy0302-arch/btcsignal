import type { APIRoute } from 'astro';
import { getMe, json } from '../../lib/auth';
import { accessOf, CONSENT_VERSION, db } from '../../lib/db';

// 현재 로그인 상태 + 이용 권한. ?view=1 이면 데모 조회수 +1
export const GET: APIRoute = async ({ cookies, url }) => {
  const me = await getMe(cookies);
  if (!me) return json({ loggedIn: false });
  const { user, member, admin } = me;
  const access = accessOf(member, admin);
  if (url.searchParams.get('view') === '1' && member && access !== 'full') {
    await db.from('members').update({ demo_views: (member.demo_views || 0) + 1 }).eq('user_id', user.id);
  }
  return json({
    loggedIn: true,
    email: user.email,
    name: user.name,
    isAdmin: admin,
    access,
    plan: member?.plan ?? null,
    expires_at: admin ? null : member?.expires_at ?? null,
    consentNeeded: member?.consent_version !== CONSENT_VERSION,
    profile: member ? { experience: member.experience, coins: member.coins, trade_style: member.trade_style, leverage: member.leverage } : null,
  });
};
