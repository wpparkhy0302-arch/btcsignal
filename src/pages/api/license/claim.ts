import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!
);

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// 결제 완료 페이지가 주문번호로 발급된 키를 가져감.
// 주문번호에 무작위 16자리가 들어 있어서 결제한 사람만 알 수 있음.
export const GET: APIRoute = async ({ url }) => {
  const order = url.searchParams.get('order') || '';
  if (!/^btcai_[a-z0-9]+_\d+_[a-f0-9]{16}$/.test(order)) {
    return json({ ok: false, status: 'invalid' }, 400);
  }

  const { data, error } = await supabase
    .from('licenses')
    .select('key, plan, expires_at')
    .eq('notes', `order:${order}`)
    .maybeSingle();

  if (error) return json({ ok: false, status: 'error' }, 500);
  if (!data) return json({ ok: true, status: 'pending' }); // 아직 블록체인 확인 중

  return json({ ok: true, status: 'ready', key: data.key, plan: data.plan, expires_at: data.expires_at });
};
