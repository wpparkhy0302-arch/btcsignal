import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { grantMonths } from '../../../lib/db';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!
);

const IPN_SECRET = process.env.NOWPAYMENTS_IPN_SECRET;

// NOWPayments IPN 서명 규칙: 객체 키를 알파벳순으로 (중첩까지) 정렬한 JSON에 HMAC-SHA512
function sortObject(value: any): any {
  if (Array.isArray(value)) return value.map(sortObject);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc: Record<string, any>, k) => {
      acc[k] = sortObject(value[k]);
      return acc;
    }, {});
  }
  return value;
}

function verifySignature(rawBody: string, signature: string, secret: string): boolean {
  const expected = crypto
    .createHmac('sha512', secret.trim())
    .update(JSON.stringify(sortObject(JSON.parse(rawBody))))
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.text();
    const signature = request.headers.get('x-nowpayments-sig');

    // HMAC 서명 검증 (시크릿이나 서명이 없으면 무조건 거절)
    if (!IPN_SECRET) {
      console.error('Missing NOWPAYMENTS_IPN_SECRET');
      return new Response('Server configuration error', { status: 500 });
    }
    if (!signature || !verifySignature(body, signature, IPN_SECRET)) {
      console.error('Invalid IPN signature');
      return new Response('Unauthorized', { status: 401 });
    }

    const payment = JSON.parse(body);
    console.log('Payment webhook received:', payment.payment_status, payment.order_id);

    // 결제 완료 상태만 처리
    if (payment.payment_status !== 'finished' && payment.payment_status !== 'confirmed') {
      return new Response('OK', { status: 200 });
    }

    const paymentId = String(payment.payment_id);
    const { data: order, error: orderErr } = await supabase
      .from('orders').select('*').eq('order_id', payment.order_id || '').maybeSingle();
    if (orderErr) {
      console.error('DB lookup error:', orderErr.message);
      return new Response('DB Error', { status: 500 }); // NOWPayments가 나중에 다시 보냄
    }
    if (!order) {
      console.error('Unknown order:', payment.order_id);
      return new Response('OK', { status: 200 });
    }
    if (order.paid_at) {
      console.log('Already processed:', payment.order_id);
      return new Response('OK', { status: 200 });
    }

    // 먼저 주문을 "결제됨"으로 잠가서 중복 연장 방지
    const { data: locked } = await supabase.from('orders')
      .update({ paid_at: new Date().toISOString(), payment_id: paymentId, status: 'paid' })
      .eq('order_id', order.order_id).is('paid_at', null)
      .select('order_id').maybeSingle();
    if (!locked) return new Response('OK', { status: 200 });

    if (!order.user_id) {
      console.error('Order has no user:', order.order_id);
      return new Response('OK', { status: 200 });
    }
    let expiresAt = '';
    try {
      expiresAt = await grantMonths(order.user_id, order.months, order.plan, 'payment');
    } catch (err) {
      // 연장 실패 시 잠금을 풀어서 NOWPayments 재전송 때 다시 처리되게 함
      await supabase.from('orders').update({ paid_at: null, status: 'created' }).eq('order_id', order.order_id);
      console.error('Grant failed:', String(err));
      return new Response('Grant Error', { status: 500 });
    }
    console.log(`✅ Membership extended: ${order.email} → ${expiresAt} (${order.plan})`);
    return new Response('OK', { status: 200 });

  } catch (e) {
    console.error('Webhook error:', e);
    return new Response('Server error', { status: 500 });
  }
};
