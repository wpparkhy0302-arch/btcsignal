import type { AstroCookies } from 'astro';
import { createHmac } from 'crypto';
import { getMe } from './auth';

// 관리자 확인: 관리자 구글 계정 또는 기존 비밀번호 로그인 쿠키
export async function isAdminRequest(cookies: AstroCookies): Promise<boolean> {
  const me = await getMe(cookies);
  if (me?.admin) return true;
  const pw = process.env.ADMIN_PASSWORD || '';
  const c = cookies.get('admin_session')?.value || '';
  return !!pw && !!c && c === createHmac('sha256', pw).update('admin-session').digest('hex');
}
