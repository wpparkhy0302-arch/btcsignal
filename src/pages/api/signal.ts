import type { APIRoute } from 'astro';
import { getMe, json } from '../../lib/auth';
import { accessOf, CONSENT_VERSION } from '../../lib/db';
import { generateSignal } from '../../lib/signal-engine.js';

// 시그널은 서버에서만 계산. 결제 안 한 계정에는 가격·지표·분석 원문을 아예 보내지 않음.
const SYMBOLS = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT']);
const TFS = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w']);
// data-api.binance.vision: 바이낸스 공식 공개 시세 주소 (미국 서버에서도 차단 안 됨)
const BINANCE = 'https://data-api.binance.vision/api/v3';

const MASK_PRICE = '$00,000.00';
const MASK_TEXT = 'Unlock the full analysis to see the detailed reasoning, entry strategy and risk notes for this signal.';

function redact(sig: any) {
  const out = structuredClone(sig);
  out.entryPrice = out.targetPrice = out.stopLoss = MASK_PRICE;
  out.analysis = out.strategy = out.riskWarn = MASK_TEXT;
  // 요약 카드(RSI, MACD)는 데모에서도 보이던 항목이라 유지, 나머지 지표는 가림
  for (const k of Object.keys(out.indicators)) {
    if (k === 'rsi' || k === 'macd') continue;
    out.indicators[k] = { val: '••', sentiment: 'neu', sub: 'Locked' };
  }
  out.locked = true;
  return out;
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const me = await getMe(cookies);
  if (!me) return json({ ok: false, error: 'login' }, 401);
  if (me.member?.consent_version !== CONSENT_VERSION && !me.admin) return json({ ok: false, error: 'consent' }, 403);

  const symbol = (url.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const tf = url.searchParams.get('tf') || '15m';
  if (!SYMBOLS.has(symbol) || !TFS.has(tf)) return json({ ok: false, error: 'bad_params' }, 400);

  try {
    const r = await fetch(`${BINANCE}/klines?symbol=${symbol}&interval=${tf}&limit=300`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const raw = await r.json();
    const kdata = raw.map((d: any[]) => ({ t: d[0] / 1000, o: +d[1], h: +d[2], l: +d[3], c: +d[4], v: +d[5] }));
    const sig = generateSignal(kdata, tf);
    const access = accessOf(me.member, me.admin);
    return json({ ok: true, access, signal: access === 'full' ? sig : redact(sig) });
  } catch (e) {
    console.error('Signal error:', String(e));
    return json({ ok: false, error: 'data' }, 502);
  }
};
