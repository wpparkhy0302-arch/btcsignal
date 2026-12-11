// @ts-nocheck
// ═══════════════════════════════════════════════════════════════
// BTC Signal AI — 시그널 엔진 v2
// 점수 합산 대신 5단계 필터:
//   ① 상위 타임프레임 방향  ② 장세(추세/횡보/관망)  ③ 진입 타이밍
//   ④ 비용 필터  ⑤ 청산 관리(손절 고정 · 트레일링 · 시간 청산)
// 규칙: 마감된 봉만 사용, 신호 다음 봉 시가 진입. 사이트와 백테스트가 같은 코드를 씀.
// ═══════════════════════════════════════════════════════════════

export const DEFAULT_PARAMS = {
  mode: 'both',          // 'trend' | 'range' | 'both'
  side: 'both',          // 'long' | 'short' | 'both'
  useHtf: true,          // 상위 타임프레임 방향 필터 사용
  adxTrend: 25,          // 이 이상이면 추세장
  adxRange: 20,          // 이 이하면 횡보장
  atrStop: 2.0,          // 손절 = 진입가 ∓ ATR × atrStop
  trailAtr: 3.0,         // 추세 모드 트레일링 = 최고(최저) 종가 ∓ ATR × trailAtr
  rangeTarget: 'mid',    // 횡보 모드 목표: 볼린저 중심선
  timeStop: 48,          // 이 봉 수가 지나면 청산
  minEdgeCost: 3,        // 예상 이동폭이 왕복 비용의 몇 배 이상일 때만 진입
  roundTripCost: 0.002,  // 왕복 비용(수수료+슬리피지), 비용 필터용
  pullbackTol: 0.002,    // 눌림목 판정: 저가가 EMA20의 +0.2% 이내까지 내려옴
};

// ── 지표 (전체 시계열을 한 번에 계산, i번째 값은 i번째 봉까지만 사용) ──
function ema(src, p) {
  const k = 2 / (p + 1), out = new Array(src.length).fill(null);
  let e = null, sum = 0;
  for (let i = 0; i < src.length; i++) {
    if (i < p - 1) { sum += src[i]; continue; }
    if (i === p - 1) { sum += src[i]; e = sum / p; } else e = src[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}
function sma(src, p) {
  const out = new Array(src.length).fill(null); let s = 0;
  for (let i = 0; i < src.length; i++) {
    s += src[i]; if (i >= p) s -= src[i - p];
    if (i >= p - 1) out[i] = s / p;
  }
  return out;
}
function rma(src, p) {   // 와일더 평활
  const out = new Array(src.length).fill(null); let r = null, s = 0;
  for (let i = 0; i < src.length; i++) {
    if (i < p - 1) { s += src[i]; continue; }
    if (i === p - 1) { s += src[i]; r = s / p; } else r = (r * (p - 1) + src[i]) / p;
    out[i] = r;
  }
  return out;
}
function stdev(src, p, mean) {
  const out = new Array(src.length).fill(null);
  for (let i = p - 1; i < src.length; i++) {
    let v = 0; for (let j = i - p + 1; j <= i; j++) v += (src[j] - mean[i]) ** 2;
    out[i] = Math.sqrt(v / p);
  }
  return out;
}

export function computeIndicators(k) {
  const n = k.length;
  const c = k.map(x => x.c), h = k.map(x => x.h), l = k.map(x => x.l);
  const tr = k.map((x, i) => i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - k[i - 1].c), Math.abs(x.l - k[i - 1].c)));
  const up = [0], dn = [0];
  for (let i = 1; i < n; i++) {
    const um = h[i] - h[i - 1], dm = l[i - 1] - l[i];
    up.push(um > dm && um > 0 ? um : 0); dn.push(dm > um && dm > 0 ? dm : 0);
  }
  const atr = rma(tr, 14), rUp = rma(up, 14), rDn = rma(dn, 14);
  const dx = atr.map((a, i) => {
    if (!a) return null;
    const p = 100 * rUp[i] / a, m = 100 * rDn[i] / a;
    return p + m === 0 ? 0 : 100 * Math.abs(p - m) / (p + m);
  });
  const adx = rma(dx.map(v => v ?? 0), 14).map((v, i) => i < 27 ? null : v);
  const gains = c.map((x, i) => i ? Math.max(x - c[i - 1], 0) : 0);
  const losses = c.map((x, i) => i ? Math.max(c[i - 1] - x, 0) : 0);
  const ag = rma(gains, 14), al = rma(losses, 14);
  const rsi = ag.map((g, i) => g === null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + g / al[i]));
  const bbMid = sma(c, 20), sd = stdev(c, 20, bbMid);
  return {
    atr, adx, rsi,
    ema20: ema(c, 20), ema50: ema(c, 50), sma200: sma(c, 200),
    bbMid, bbUp: bbMid.map((m, i) => m === null ? null : m + 2 * sd[i]), bbLo: bbMid.map((m, i) => m === null ? null : m - 2 * sd[i]),
  };
}

// 상위 타임프레임 방향: 각 봉 시점에 "이미 마감된" 상위봉 기준 (미래 참조 없음)
// k, htf: [{ t(봉 시작 ms), o, h, l, c, v }], tfMs/htfMs: 봉 길이(ms)
export function htfBiasSeries(k, tfMs, htf, htfMs) {
  const ind = computeIndicators(htf);
  const out = new Array(k.length).fill('none');
  let j = -1;
  for (let i = 0; i < k.length; i++) {
    const closeTime = k[i].t + tfMs;                     // 현재 봉 마감 시각
    while (j + 1 < htf.length && htf[j + 1].t + htfMs <= closeTime) j++;
    if (j < 1 || ind.sma200[j] === null) continue;
    const up = htf[j].c > ind.sma200[j] && ind.ema50[j] > ind.ema50[j - 1];
    const dn = htf[j].c < ind.sma200[j] && ind.ema50[j] < ind.ema50[j - 1];
    out[i] = up ? 'up' : dn ? 'down' : 'none';
  }
  return out;
}

// ── i번째(마감된) 봉에서 진입 신호 판단 ──
// 반환: null 이거나 { side, mode, stop, target, trail, reasons[] }
export function entrySignal(k, ind, i, bias, P = DEFAULT_PARAMS) {
  if (i < 201) return null;
  const x = k[i], px = k[i - 1];
  const atr = ind.atr[i], adx = ind.adx[i];
  if (!atr || adx === null || ind.sma200[i] === null) return null;
  const regime = adx >= P.adxTrend ? 'trend' : adx <= P.adxRange ? 'range' : 'none';
  const b = P.useHtf ? bias : 'any';
  const allowLong = P.side !== 'short' && (b === 'any' || b === 'up' || (regime === 'range' && b !== 'down'));
  const allowShort = P.side !== 'long' && (b === 'any' || b === 'down' || (regime === 'range' && b !== 'up'));
  let sig = null;

  if (regime === 'trend' && P.mode !== 'range') {
    const e20 = ind.ema20[i], e50 = ind.ema50[i];
    // 상승추세 눌림목: EMA20>EMA50, 저가가 EMA20 근처까지 내려왔다가 EMA20 위 양봉 마감
    if (allowLong && e20 > e50 && x.c > ind.sma200[i] && x.l <= e20 * (1 + P.pullbackTol) && x.c > e20 && x.c > x.o)
      sig = { side: 'long', mode: 'trend', stop: x.c - P.atrStop * atr, target: null, trail: P.trailAtr * atr,
        reasons: ['추세장 (ADX ' + adx.toFixed(0) + ')', '상승추세 눌림목 반등 (EMA20)', 'MA200 위'] };
    else if (allowShort && e20 < e50 && x.c < ind.sma200[i] && x.h >= e20 * (1 - P.pullbackTol) && x.c < e20 && x.c < x.o)
      sig = { side: 'short', mode: 'trend', stop: x.c + P.atrStop * atr, target: null, trail: P.trailAtr * atr,
        reasons: ['추세장 (ADX ' + adx.toFixed(0) + ')', '하락추세 되돌림 실패 (EMA20)', 'MA200 아래'] };
  }

  if (!sig && regime === 'range' && P.mode !== 'trend') {
    const lo = ind.bbLo[i], up = ind.bbUp[i], plo = ind.bbLo[i - 1], pup = ind.bbUp[i - 1];
    const r = ind.rsi[i], pr = ind.rsi[i - 1];
    // 횡보장: 밴드 밖으로 나갔다가 안으로 재진입 + RSI 30/70 회복
    if (allowLong && px.c < plo && x.c > lo && pr < 35 && r > pr)
      sig = { side: 'long', mode: 'range', stop: Math.min(x.l, px.l) - 0.5 * atr, target: ind.bbMid[i], trail: null,
        reasons: ['횡보장 (ADX ' + adx.toFixed(0) + ')', '볼린저 하단 이탈 후 복귀', 'RSI 반등'] };
    else if (allowShort && px.c > pup && x.c < up && pr > 65 && r < pr)
      sig = { side: 'short', mode: 'range', stop: Math.max(x.h, px.h) + 0.5 * atr, target: ind.bbMid[i], trail: null,
        reasons: ['횡보장 (ADX ' + adx.toFixed(0) + ')', '볼린저 상단 이탈 후 복귀', 'RSI 하락'] };
  }
  if (!sig) return null;

  // ④ 비용 필터: 기대 이동폭이 왕복 비용의 minEdgeCost배 이상이어야 함
  const expMove = sig.mode === 'trend' ? P.trailAtr * atr : Math.abs(sig.target - x.c);
  if (expMove / x.c < P.roundTripCost * P.minEdgeCost) return null;
  sig.regime = regime;
  return sig;
}

// ── 포지션 상태 업데이트 (봉 하나 진행). 사이트 이벤트와 백테스트가 공유 ──
// pos: { side, entry, stop, target, trail, best, bars }
// 반환: { exit: price, reason } 또는 null (보수적으로: 같은 봉에서 손절·목표 둘 다 닿으면 손절)
export function stepPosition(pos, bar, P = DEFAULT_PARAMS) {
  pos.bars++;
  const L = pos.side === 'long';
  // 갭: 시가가 이미 손절선 넘어 시작
  if (L ? bar.o <= pos.stop : bar.o >= pos.stop) return { exit: bar.o, reason: '손절' };
  if (L ? bar.l <= pos.stop : bar.h >= pos.stop) return { exit: pos.stop, reason: pos.trailed ? '트레일링' : '손절' };
  if (pos.target !== null) {
    if (L ? bar.o >= pos.target : bar.o <= pos.target) return { exit: bar.o, reason: '목표' };
    if (L ? bar.h >= pos.target : bar.l <= pos.target) return { exit: pos.target, reason: '목표' };
  }
  // 트레일링: 봉 마감 후 다음 봉부터 적용
  if (pos.trail) {
    pos.best = L ? Math.max(pos.best, bar.c) : Math.min(pos.best, bar.c);
    const ns = L ? pos.best - pos.trail : pos.best + pos.trail;
    if (L ? ns > pos.stop : ns < pos.stop) { pos.stop = ns; pos.trailed = true; }
  }
  if (pos.bars >= P.timeStop) return { exit: bar.c, reason: '시간청산' };
  return null;
}
