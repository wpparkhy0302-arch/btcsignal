import type { APIRoute } from 'astro';
import { getUser, json } from '../../../lib/auth';
import { db } from '../../../lib/db';

const ALLOWED = {
  experience: ['new', 'lt1', '1to3', 'gt3'],
  trade_style: ['scalp', 'swing', 'long'],
  leverage: ['none', 'le5', 'gt5'],
  goal: ['reference', 'learn', 'bot'],
};
const COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];

// 트레이딩 스타일 저장 (skip=true면 건너뛰기만 기록)
export const POST: APIRoute = async ({ cookies, request }) => {
  const user = await getUser(cookies);
  if (!user) return json({ ok: false }, 401);
  const b = await request.json().catch(() => ({}));
  const row: Record<string, unknown> = { onboarded_at: new Date().toISOString() };
  if (!b.skip) {
    for (const [k, vals] of Object.entries(ALLOWED)) if (vals.includes(b[k])) row[k] = b[k];
    if (Array.isArray(b.coins)) row.coins = b.coins.filter((c: string) => COINS.includes(c)).slice(0, 4);
  }
  const { error } = await db.from('members').update(row).eq('user_id', user.id);
  return json({ ok: !error });
};
