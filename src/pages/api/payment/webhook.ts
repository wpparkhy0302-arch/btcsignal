import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!
);

const IPN_SECRET = process.env.NOWPAYMENTS_IPN_SECRET;

const PLAN_MONTHS: Record<string, number> = {
  '1month': 1,
  '3month': 3,
  '12month': 12,
};

// 관리자 발급 키와 같은 형식 (BTCAI-XXXX-XXXX-XXXX), 암호학적 난수 사용
function generateLicenseKey(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => Array.from({ length: 4 }, () =>
    chars[crypto.randomBytes(1)[0] % chars.length]
  ).join('');
  return `BTCAI-${seg()}-${seg()}-${seg()}`;
}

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

    // order_id 파싱: btcai_1month_1234567890
    const parts = (payment.order_id || '').split('_');
    const plan = parts[1] || '1month';
    const months = PLAN_MONTHS[plan] || 1;

    // 만료일 계산
    const expiresAt = new Date();
    expiresAt.setMonth(expiresAt.getMonth() + months);

    // 중복 처리 방지: payment_id 확인
    const paymentId = String(payment.payment_id);
    const { data: existing, error: lookupError } = await supabase
      .from('licenses')
      .select('id')
      .eq('payment_id', paymentId)
      .maybeSingle();

    if (lookupError) {
      console.error('DB lookup error:', lookupError.message);
      return new Response('DB Error', { status: 500 }); // NOWPayments가 나중에 다시 보냄
    }

    if (existing) {
      console.log('Already processed:', payment.payment_id);
      return new Response('OK', { status: 200 });
    }

    // 라이선스 키 생성 (중복 없을 때까지)
    let licenseKey = '';
    let attempts = 0;
    while (attempts < 5) {
      licenseKey = generateLicenseKey();
      const { data: dup } = await supabase
        .from('licenses')
        .select('id')
        .eq('key', licenseKey)
        .maybeSingle();
      if (!dup) break;
      attempts++;
    }

    // DB 저장
    const { error } = await supabase
      .from('licenses')
      .insert({
        key: licenseKey,
        plan: plan,
        status: 'active',
        payment_id: paymentId,
        payment_amount: payment.price_amount,
        payment_currency: payment.price_currency,
        buyer_email: payment.payer_email || null,
        issued_at: new Date().toISOString(),
        expires_at: expiresAt.toISOString(),
        max_devices: 2,
        notes: `order:${payment.order_id || ''}`, // 결제 완료 페이지에서 키를 찾을 때 사용
      });

    if (error) {
      console.error('DB insert error:', error);
      return new Response('DB Error', { status: 500 });
    }

    console.log(`✅ License created: ${licenseKey} for plan ${plan}`);

    // TODO: 이메일 발송 (Resend API)
    // if (payment.payer_email) { await sendLicenseEmail(payment.payer_email, licenseKey, plan, expiresAt); }

    return new Response('OK', { status: 200 });

  } catch (e) {
    console.error('Webhook error:', e);
    return new Response('Server error', { status: 500 });
  }
};
