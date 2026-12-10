import { createClient } from '@supabase/supabase-js';

// 서버 전용 DB 클라이언트 (서비스 키). 절대 브라우저로 보내지 말 것.
export const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const CONSENT_VERSION = '2026-12-11';
export const DAY_MS = 24 * 60 * 60 * 1000;

// 이용권 연장: 남은 기간이 있으면 그 뒤에 이어 붙임
export function extendFrom(currentExpiry: string | null, months: number): string {
  const now = Date.now();
  const base = currentExpiry && new Date(currentExpiry).getTime() > now ? new Date(currentExpiry).getTime() : now;
  return new Date(base + months * 30 * DAY_MS).toISOString();
}

export async function isAdminEmail(email?: string | null): Promise<boolean> {
  if (!email) return false;
  const { data } = await db.from('admins').select('email').eq('email', email.toLowerCase()).maybeSingle();
  return !!data;
}

export type Access = 'full' | 'demo' | 'expired' | 'suspended';

export function accessOf(member: any, isAdmin: boolean): Access {
  if (isAdmin) return 'full';
  if (!member) return 'demo';
  if (member.status === 'suspended') return 'suspended';
  if (member.expires_at && new Date(member.expires_at).getTime() > Date.now()) return 'full';
  return member.expires_at ? 'expired' : 'demo';
}

// 회원에게 개월 수만큼 이용권 지급/연장
export async function grantMonths(userId: string, months: number, plan: string, source: string) {
  const { data: m } = await db.from('members').select('expires_at').eq('user_id', userId).maybeSingle();
  const expires_at = extendFrom(m?.expires_at ?? null, months);
  const { error } = await db.from('members').update({ expires_at, plan, source, status: 'active' }).eq('user_id', userId);
  if (error) throw new Error(error.message);
  return expires_at;
}
