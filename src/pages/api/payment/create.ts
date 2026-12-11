import type { APIRoute } from 'astro';
import { randomBytes } from 'crypto';
import { getMe } from '../../../lib/auth';
import { db, CONSENT_VERSION } from '../../../lib/db';

const PLANS: Record<string, { amount: number; months: number; label: string }> = {
  '1month':  { amount: 39,  months: 1,  label: '1 Month' },
  '3month':  { amount: 99,  months: 3,  label: '3 Months' },
  '12month': { amount: 249, months: 12, label: '12 Months' },
};

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  const NOWPAYMENTS_API_KEY = process.env.NOWPAYMENTS_API_KEY;
  const BASE_URL = process.env.PUBLIC_BASE_URL || url.origin;

  const plan = url.searchParams.get('plan') || '';
  const planData = PLANS[plan];
  if (!planData) return new Response('Invalid plan', { status: 400 });

  // 결제는 로그인한 계정에 연결됨
  const me = await getMe(cookies);
  const here = `/api/payment/create?plan=${plan}`;
  if (!me) return redirect(`/login?next=${encodeURIComponent(here)}`, 302);
  if (me.member?.consent_version !== CONSENT_VERSION) return redirect(`/consent?next=${encodeURIComponent(here)}`, 302);

  if (!NOWPAYMENTS_API_KEY) {
    console.error('Missing NOWPAYMENTS_API_KEY');
    return new Response('Server configuration error', { status: 500 });
  }

  const orderId = `btcai_${plan}_${Date.now()}_${randomBytes(8).toString('hex')}`;
  const { error: orderError } = await db.from('orders').insert({
    order_id: orderId, user_id: me.user.id, email: me.user.email,
    plan, months: planData.months, amount: planData.amount,
  });
  if (orderError) {
    console.error('Order save failed:', orderError.message);
    return new Response('Could not start checkout. Please try again in a minute.', { status: 503 });
  }

  try {
    const res = await fetch('https://api.nowpayments.io/v1/invoice', {
      method: 'POST',
      headers: { 'x-api-key': NOWPAYMENTS_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        price_amount: planData.amount,
        price_currency: 'usd',
        pay_currency: 'usdttrc20',
        order_id: orderId,
        order_description: `BTC Signal AI - ${planData.label}`,
        ipn_callback_url: `${BASE_URL}/api/payment/webhook`,
        success_url: `${BASE_URL}/payment/success?order=${orderId}`,
        cancel_url: `${BASE_URL}/signal#pricing`,
        is_fixed_rate: false,
        is_fee_paid_by_user: false,
      }),
    });
    const text = await res.text();
    console.log('NOWPayments raw response:', res.status, text.substring(0, 300));
    const data = JSON.parse(text);
    if (!res.ok || !data.invoice_url) {
      return new Response(JSON.stringify({ error: 'Payment creation failed' }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      });
    }
    return redirect(data.invoice_url, 302);
  } catch (e) {
    console.error('Payment error:', String(e));
    return new Response(JSON.stringify({ error: 'Payment creation failed' }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    });
  }
};
