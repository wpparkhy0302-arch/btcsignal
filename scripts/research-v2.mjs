// ═══════════════════════════════════════════════════════════════
// 엔진 v2 연구·백테스트
//   node scripts/research-v2.mjs            (바이낸스에서 2년치 받아서 실행, 이후 캐시 재사용)
//   node scripts/research-v2.mjs --synthetic (가짜 데이터로 동작만 확인)
// 결과: results/research_v2.md
// ═══════════════════════════════════════════════════════════════
import fs from 'fs';
import path from 'path';
import { computeIndicators, htfBiasSeries, entrySignal, stepPosition, DEFAULT_PARAMS } from '../src/lib/signal-engine-v2.js';

const SYNTH = process.argv.includes('--synthetic');
const DAYS = 730;
const TFS = { '15m': 15 * 60e3, '1h': 60 * 60e3, '4h': 4 * 60 * 60e3 };
const HTF = '4h';
const COSTS = { '시장가(왕복 0.20%)': 0.002, '지정가(왕복 0.08%)': 0.0008 };
const FRACTION = 0.25;          // 계좌의 25%만 사용
const START_EQ = 10000;
const TRAIN_M = 6, TEST_M = 3;  // 워크포워드: 6개월로 고르고 3개월로 검증
const MIN_TRAIN_TRADES = 15;

fs.mkdirSync('data', { recursive: true });
fs.mkdirSync('results', { recursive: true });

// ── 데이터 ─────────────────────────────────────────────
async function fetchKlines(tf) {
  const file = `data/v2_btcusdt_${tf}.json`;
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const end = Date.now(), start = end - DAYS * 864e5 - 250 * TFS[HTF];
  const out = [];
  let from = start;
  while (from < end) {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${tf}&startTime=${from}&limit=1500`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Binance ${r.status}: ${await r.text()}`);
    const rows = await r.json();
    if (!rows.length) break;
    for (const d of rows) out.push({ t: d[0], o: +d[1], h: +d[2], l: +d[3], c: +d[4], v: +d[5] });
    from = rows[rows.length - 1][0] + TFS[tf];
    process.stdout.write(`\r${tf} ${out.length}봉 받는 중...`);
  }
  // 진행 중인 마지막 봉 제거
  while (out.length && out[out.length - 1].t + TFS[tf] > Date.now()) out.pop();
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`\r${tf} ${out.length}봉 저장`);
  return out;
}
function synthetic(tf) {
  const n = Math.floor(DAYS * 864e5 / TFS[tf]) + 300, out = [];
  let p = 60000, t = Date.now() - n * TFS[tf], drift = 0;
  let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < n; i++) {
    if (i % 500 === 0) drift = (rnd() - 0.5) * 0.002;
    const o = p, ch = drift + (rnd() - 0.5) * 0.01 * Math.sqrt(TFS[tf] / 9e5);
    p = Math.max(1000, p * (1 + ch));
    out.push({ t, o, h: Math.max(o, p) * (1 + rnd() * 0.003), l: Math.min(o, p) * (1 - rnd() * 0.003), c: p, v: 100 + rnd() * 100 });
    t += TFS[tf];
  }
  return out;
}

// ── 백테스트 ───────────────────────────────────────────
// [from, to) 구간의 봉에서 신호를 보고 매매. 다음 봉 시가 진입, 비용은 왕복의 절반씩 진입·청산에.
function simulate(k, ind, bias, P, cost, from, to) {
  let eq = START_EQ, peak = START_EQ, mdd = 0, pos = null;
  const trades = [];
  const side = cost / 2;
  for (let i = Math.max(from, 201); i < to; i++) {
    const bar = k[i];
    if (pos) {
      const ex = stepPosition(pos, bar, P);
      const last = i === to - 1;
      if (ex || last) {
        const exitPx = ex ? ex.exit : bar.c;
        const gross = pos.side === 'long' ? exitPx / pos.entry - 1 : pos.entry / exitPx - 1;
        const net = gross - cost;                      // 진입+청산 비용
        eq += pos.notional * net;
        trades.push({ net, reason: ex ? ex.reason : '기간종료', mode: pos.mode, side: pos.side });
        pos = null;
      } else {
        const mtm = pos.side === 'long' ? bar.c / pos.entry - 1 : pos.entry / bar.c - 1;
        const cur = eq + pos.notional * (mtm - side);
        peak = Math.max(peak, cur); mdd = Math.max(mdd, (peak - cur) / peak);
        continue;
      }
    }
    peak = Math.max(peak, eq); mdd = Math.max(mdd, (peak - eq) / peak);
    if (i + 1 >= to) continue;
    const sig = entrySignal(k, ind, i, bias[i], P);
    if (!sig) continue;
    const nb = k[i + 1], entry = nb.o;
    // 시가가 이미 손절선을 넘었으면 진입 취소
    if (sig.side === 'long' ? entry <= sig.stop : entry >= sig.stop) continue;
    if (sig.target !== null && (sig.side === 'long' ? entry >= sig.target : entry <= sig.target)) continue;
    pos = { side: sig.side, mode: sig.mode, entry, stop: sig.stop, target: sig.target, trail: sig.trail,
      best: entry, bars: 0, notional: eq * FRACTION };
  }
  const n = trades.length, wins = trades.filter(t => t.net > 0);
  const gp = wins.reduce((s, t) => s + t.net, 0), gl = -trades.filter(t => t.net <= 0).reduce((s, t) => s + t.net, 0);
  return {
    trades: n, win: n ? wins.length / n : 0, exp: n ? trades.reduce((s, t) => s + t.net, 0) / n : 0,
    ret: eq / START_EQ - 1, mdd, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
  };
}

// ── 파라미터 조합 ──────────────────────────────────────
function grid() {
  const out = [];
  for (const mode of ['trend', 'range', 'both'])
    for (const side of ['both', 'long'])
      for (const useHtf of [true, false])
        for (const adxTrend of [22, 25, 30])
          for (const atrStop of [1.5, 2.5])
            for (const trailAtr of [2, 3, 4])
              for (const timeStop of [24, 48, 96])
                out.push({ ...DEFAULT_PARAMS, mode, side, useHtf, adxTrend, atrStop, trailAtr, timeStop });
  return out;
}
const label = P => `${P.mode}/${P.side}/${P.useHtf ? 'HTF' : 'noHTF'}/ADX${P.adxTrend}/SL${P.atrStop}/TR${P.trailAtr}/T${P.timeStop}`;

// ── 지표별 효과 진단 ───────────────────────────────────
function diagnose(k, ind, bias, cost) {
  const c = k.map(x => x.c), H = [4, 12, 24];
  const vMA = []; let s = 0;
  for (let i = 0; i < k.length; i++) { s += k[i].v; if (i >= 20) s -= k[i - 20].v; vMA.push(i >= 19 ? s / 20 : null); }
  const conds = {
    'RSI<30 (롱 관점)': i => ind.rsi[i] < 30,
    'RSI>70 (숏 관점)': i => ind.rsi[i] > 70,
    '볼린저 하단 아래 마감 (롱)': i => c[i] < ind.bbLo[i],
    '볼린저 상단 위 마감 (숏)': i => c[i] > ind.bbUp[i],
    'MA200 위 (롱)': i => c[i] > ind.sma200[i],
    'MA200 아래 (숏)': i => c[i] < ind.sma200[i],
    'EMA20>EMA50 (롱)': i => ind.ema20[i] > ind.ema50[i],
    'EMA20<EMA50 (숏)': i => ind.ema20[i] < ind.ema50[i],
    'ADX>25 & EMA20>EMA50 (롱)': i => ind.adx[i] > 25 && ind.ema20[i] > ind.ema50[i],
    'ADX>25 & EMA20<EMA50 (숏)': i => ind.adx[i] > 25 && ind.ema20[i] < ind.ema50[i],
    '4h 상승 방향 (롱)': i => bias[i] === 'up',
    '4h 하락 방향 (숏)': i => bias[i] === 'down',
    '거래량 1.5배 급증 + 양봉 (롱)': i => vMA[i] && k[i].v > 1.5 * vMA[i] && k[i].c > k[i].o,
    '거래량 1.5배 급증 + 음봉 (숏)': i => vMA[i] && k[i].v > 1.5 * vMA[i] && k[i].c < k[i].o,
  };
  const rows = [];
  for (const [name, f] of Object.entries(conds)) {
    const short = name.includes('(숏)');
    const r = { name, n: 0 };
    for (const h of H) {
      let sum = 0, hit = 0, cnt = 0;
      for (let i = 201; i < k.length - h; i++) {
        if (ind.adx[i] === null || ind.sma200[i] === null || !f(i)) continue;
        let fr = c[i + h] / c[i] - 1; if (short) fr = -fr;
        sum += fr; hit += fr > 0 ? 1 : 0; cnt++;
      }
      r['m' + h] = cnt ? sum / cnt : 0; r['h' + h] = cnt ? hit / cnt : 0; r.n = cnt;
    }
    r.edge = Math.max(r.m4, r.m12, r.m24) > cost;
    rows.push(r);
  }
  return rows;
}

// ── 실행 ───────────────────────────────────────────────
const pct = (x, d = 2) => (x * 100).toFixed(d) + '%';
const md = [];
md.push(`# 엔진 v2 연구 결과`, ``, `- 생성: ${new Date().toISOString()}${SYNTH ? ' (가짜 데이터 테스트)' : ''}`,
  `- 규칙: 마감 봉 신호 → 다음 봉 시가 진입, 계좌 ${FRACTION * 100}% 사용, 레버리지 없음`,
  `- 워크포워드: ${TRAIN_M}개월로 설정 선택 → 다음 ${TEST_M}개월 검증, 끝까지 반복 (검증 구간만 이어 붙인 성적)`, ``);

const data = {};
for (const tf of Object.keys(TFS)) data[tf] = SYNTH ? synthetic(tf) : await fetchKlines(tf);
const htf = data[HTF];
const G = grid();
const summary = [];
const t0 = Date.now();

for (const tf of Object.keys(TFS)) {
  const k = data[tf], ind = computeIndicators(k), bias = htfBiasSeries(k, TFS[tf], htf, TFS[HTF]);
  const first = k.findIndex(x => x.t >= k[k.length - 1].t - DAYS * 864e5);
  const span = k[k.length - 1].t - k[first].t;
  md.push(`## ${tf} (${new Date(k[first].t).toISOString().slice(0, 10)} ~ ${new Date(k[k.length - 1].t).toISOString().slice(0, 10)}, ${k.length - first}봉)`, ``);

  // 1) 지표 진단
  md.push(`### 지표별 효과 (조건 발생 후 N봉 뒤 평균 수익률 / 상승 확률). ✅ = 시장가 왕복 비용 0.2% 초과`, ``,
    `| 조건 | 발생 수 | 4봉 후 | 12봉 후 | 24봉 후 | |`, `|---|---|---|---|---|---|`);
  for (const r of diagnose(k.slice(0), ind, bias, 0.002))
    md.push(`| ${r.name} | ${r.n} | ${pct(r.m4)} / ${pct(r.h4, 0)} | ${pct(r.m12)} / ${pct(r.h12, 0)} | ${pct(r.m24)} / ${pct(r.h24, 0)} | ${r.edge ? '✅' : ''} |`);
  md.push(``);

  // 2) 워크포워드
  const idxAt = ts => { const j = k.findIndex(x => x.t >= ts); return j < 0 ? k.length : j; };
  const MONTH = 30.4 * 864e5;
  for (const [cname, cost] of Object.entries(COSTS)) {
    const Gc = G.map(P => ({ ...P, roundTripCost: cost }));
    let eq = 1, wins = 0, trades = 0, expSum = 0, posWin = 0, windows = 0, worstDD = 0;
    const picks = [];
    for (let ts = k[first].t; ts + (TRAIN_M + TEST_M) * MONTH <= k[k.length - 1].t + MONTH * 0.5; ts += TEST_M * MONTH) {
      const a = idxAt(ts), b = idxAt(ts + TRAIN_M * MONTH), c2 = Math.min(idxAt(ts + (TRAIN_M + TEST_M) * MONTH), k.length);
      let best = null;
      for (const P of Gc) {
        const r = simulate(k, ind, bias, P, cost, a, b);
        if (r.trades < MIN_TRAIN_TRADES) continue;
        if (!best || r.exp > best.r.exp) best = { P, r };
      }
      windows++;
      if (!best) { picks.push(`${new Date(k[b].t).toISOString().slice(0, 10)}: 조건 만족 설정 없음 → 매매 안 함`); continue; }
      const t = simulate(k, ind, bias, best.P, cost, b, c2);
      eq *= 1 + t.ret; trades += t.trades; wins += t.win * t.trades; expSum += t.exp * t.trades;
      if (t.ret > 0) posWin++; worstDD = Math.max(worstDD, t.mdd);
      picks.push(`${new Date(k[b].t).toISOString().slice(0, 10)}~: ${label(best.P)} | 학습 ${pct(best.r.ret)} → 검증 ${pct(t.ret)} (${t.trades}회)`);
    }
    // 전체 기간 단일 최고 설정 (참고용, 과최적화된 수치)
    let full = null;
    for (const P of Gc) { const r = simulate(k, ind, bias, P, cost, first, k.length); if (r.trades >= 30 && (!full || r.exp > full.r.exp)) full = { P, r }; }
    const bh = k[k.length - 1].c / k[first].c - 1;
    const row = { tf, cname, oos: eq - 1, trades, win: trades ? wins / trades : 0, exp: trades ? expSum / trades : 0, posWin, windows, worstDD, bh, full };
    summary.push(row);
    md.push(`### 워크포워드 · ${cname}`, ``,
      `- **검증 구간 누적 수익: ${pct(row.oos)}** (같은 기간 25% 비중 보유: ${pct(bh * FRACTION)}, 100% 보유: ${pct(bh)})`,
      `- 거래 ${trades}회 · 승률 ${pct(row.win, 1)} · 거래당 기대값 ${pct(row.exp, 3)} · 플러스 구간 ${posWin}/${windows} · 구간 최대낙폭 ${pct(worstDD, 1)}`,
      full ? `- (참고·과최적화) 전체 기간 최고 설정: ${label(full.P)} → ${pct(full.r.ret)}, ${full.r.trades}회, PF ${full.r.pf.toFixed(2)}` : `- (참고) 전체 기간에 30회 이상 거래한 설정 없음`,
      ``, `<details><summary>구간별 선택 설정</summary>`, ``, ...picks.map(p => `- ${p}`), ``, `</details>`, ``);
    console.log(`${tf} · ${cname}: 검증 누적 ${pct(row.oos)} / 거래 ${trades} / 기대값 ${pct(row.exp, 3)} / 플러스 ${posWin}/${windows}`);
  }
}

// 요약
summary.sort((a, b) => b.oos - a.oos);
md.splice(5, 0, ``, `## 요약 (검증 구간 누적 수익 순)`, ``,
  `| 타임프레임 | 비용 | 검증 누적 수익 | 거래 수 | 승률 | 거래당 기대값 | 플러스 구간 | 최대낙폭 | 25% 보유 |`, `|---|---|---|---|---|---|---|---|---|`,
  ...summary.map(r => `| ${r.tf} | ${r.cname} | **${pct(r.oos)}** | ${r.trades} | ${pct(r.win, 1)} | ${pct(r.exp, 3)} | ${r.posWin}/${r.windows} | ${pct(r.worstDD, 1)} | ${pct(r.bh * FRACTION)} |`),
  ``, summary.every(r => r.oos <= 0) ? `> ⚠️ 모든 조합이 검증 구간에서 마이너스입니다. 현재 규칙으로는 비용을 이기는 엣지가 확인되지 않았습니다.` :
    `> 검증 구간에서 플러스인 조합이 있습니다. 거래 수가 충분한지(최소 50회 이상), 플러스 구간 비율이 절반 이상인지 함께 확인하세요.`, ``);
fs.writeFileSync('results/research_v2.md', md.join('\n'));
console.log(`\n완료 (${((Date.now() - t0) / 1000).toFixed(0)}초) → results/research_v2.md`);
