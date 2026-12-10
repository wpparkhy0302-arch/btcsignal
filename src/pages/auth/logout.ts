import type { APIRoute } from 'astro';
import { logout } from '../../lib/auth';

export const GET: APIRoute = async ({ cookies, redirect }) => {
  logout(cookies);
  cookies.delete('btcai_session', { path: '/' });
  return redirect('/', 302);
};
