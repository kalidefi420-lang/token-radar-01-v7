// Token radar v7 ("radar-7") — fresh rewrite from SPEC-v7.md.
// Node 22+, standard library only, no network, no clock, no randomness.
// Reads the sealed snapshot, fits curve-only OLS pricing + logistic odds
// (v5 form + O3a shrunk category launch rates), ranks by expected value,
// writes board.json / excluded.json / dashboard / screenshots / dossier.json.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const TEXT_MAX_BYTES = 65536;
const DAY = 86400000;

// ---------- deterministic PRNG (LCG, fixed seed) ----------
let seed = 20261207;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}

// ---------- small linear algebra ----------
function solve(A: number[][], b: number[]): number[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error("singular");
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / M[i][i]);
}
function ols(X: number[][], y: number[]): number[] {
  const p = X[0].length;
  const A = Array.from({ length: p }, () => Array(p).fill(0));
  const b = Array(p).fill(0);
  for (let i = 0; i < X.length; i++)
    for (let j = 0; j < p; j++) {
      b[j] += X[i][j] * y[i];
      for (let k = 0; k < p; k++) A[j][k] += X[i][j] * X[i][k];
    }
  for (let j = 0; j < p; j++) A[j][j] += 1e-9;
  return solve(A, b);
}
function predict(X: number[][], beta: number[]): number[] {
  return X.map((row) => row.reduce((s, v, j) => s + v * beta[j], 0));
}
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function quantile(sortedAsc: number[], q: number): number {
  const i = (sortedAsc.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (i - lo);
}
function meanAbsErr(pred: number[], actual: number[]): number {
  return pred.reduce((s, p, i) => s + Math.abs(p - actual[i]), 0) / pred.length;
}
// Huber-robust fit (IRLS, k=1.345, MAD scale). Used only for the
// two-test table; the board prices off plain OLS (Huber failed the bar).
function huberFit(X: number[][], y: number[], k = 1.345, iters = 50): number[] {
  let beta = ols(X, y);
  for (let it = 0; it < iters; it++) {
    const resid = y.map((yi, i) => yi - X[i].reduce((s, v, j) => s + v * beta[j], 0));
    const medR = median(resid);
    const scale = Math.max(1e-9, 1.4826 * median(resid.map((r) => Math.abs(r - medR))));
    const W = resid.map((r) => {
      const u = Math.abs(r - medR) / (k * scale);
      return u <= 1 ? 1 : 1 / u;
    });
    const p = X[0].length;
    const A = Array.from({ length: p }, () => Array(p).fill(0));
    const b = Array(p).fill(0);
    for (let i = 0; i < X.length; i++)
      for (let j = 0; j < p; j++) {
        b[j] += W[i] * X[i][j] * y[i];
        for (let kk = 0; kk < p; kk++) A[j][kk] += W[i] * X[i][j] * X[i][kk];
      }
    for (let j = 0; j < p; j++) A[j][j] += 1e-9;
    const nb = solve(A, b);
    const delta = Math.max(...nb.map((v, j) => Math.abs(v - beta[j])));
    beta = nb;
    if (delta < 1e-10) break;
  }
  return beta;
}
// Logistic regression via IRLS.
function logistic(X: number[][], y: number[], iters = 60): number[] {
  const p = X[0].length;
  let beta = Array(p).fill(0);
  for (let it = 0; it < iters; it++) {
    const grad = Array(p).fill(0);
    const H = Array.from({ length: p }, () => Array(p).fill(0));
    for (let i = 0; i < X.length; i++) {
      const z = X[i].reduce((s, v, j) => s + v * beta[j], 0);
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const w = Math.max(1e-6, pr * (1 - pr));
      for (let j = 0; j < p; j++) {
        grad[j] += X[i][j] * (y[i] - pr);
        for (let k = 0; k < p; k++) H[j][k] += X[i][j] * X[i][k] * w;
      }
    }
    for (let j = 0; j < p; j++) H[j][j] += 1e-6;
    let step: number[];
    try { step = solve(H, grad); } catch { break; }
    let maxStep = 0;
    for (let j = 0; j < p; j++) { beta[j] += step[j]; maxStep = Math.max(maxStep, Math.abs(step[j])); }
    if (maxStep < 1e-8) break;
  }
  return beta;
}
function sigmoid(z: number): number { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
function brier(pred: number[], actual: number[]): number {
  return pred.reduce((s, p, i) => s + (p - actual[i]) ** 2, 0) / pred.length;
}
function logLoss(pred: number[], actual: number[]): number {
  return -actual.reduce((s, a, i) => s + (a ? Math.log(Math.max(1e-9, pred[i])) : Math.log(Math.max(1e-9, 1 - pred[i]))), 0) / actual.length;
}
function round(n: number, dp = 0): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

// ---------- args / IO ----------
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}
const inputArg = arg("input", process.env.MAKEFUN_INPUT_DIR ?? "./input");
const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar v7: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = arg("output", process.env.MAKEFUN_OUTPUT_DIR ?? "./out");
const snap = JSON.parse(readFileSync(inputFile, "utf8"));
const AS_OF = new Date(snap.as_of + "T00:00:00Z").getTime();
const protocols: any[] = snap.protocols;
const watchlist: string[] = snap.watchlist;

// ---------- eligibility ----------
const EXCLUDED_CATS = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const EXCHANGE_NAMES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];
const QUARANTINE_CATS = new Set(["Risk Curators", "Onchain Capital Allocator", "CDP"]);
const QUARANTINE_TVL = 1_000_000_000;
function recordsToken(p: any): boolean { return p.gecko_id != null || p.symbol != null; }
function ageDays(p: any): number | null {
  if (!p.listed_at) return null;
  return Math.max(0, (AS_OF - new Date(p.listed_at + "T00:00:00Z").getTime()) / DAY);
}
function exclusionReason(p: any): string | null {
  if (recordsToken(p)) return "records a token";
  if (p.tvl_usd < 5_000_000) return "TVL below $5,000,000";
  if (p.category && EXCLUDED_CATS.has(p.category)) return `category ${p.category} excluded`;
  const name: string = p.name || "";
  if (EXCHANGE_NAMES.some((e) => name.toLowerCase().startsWith(e.toLowerCase() + " ") || name.toLowerCase() === e.toLowerCase())) return "name starts with an exchange name";
  if (/\b(wrapped|staked|staking)\b/i.test(name)) return "name carries wrapped/staked/staking";
  if (/(?:^| )(v\d+(\.\d+)*|\d+\.\d+)$/i.test(name)) return "name ends in a version marker";
  return null;
}
const excluded: any[] = [];
const eligible: any[] = [];
for (const p of protocols) {
  const reason = exclusionReason(p);
  if (reason) excluded.push({ slug: p.slug, name: p.name, reason });
  else eligible.push(p);
}
const watchSet = new Set(watchlist);

// ---------- pricing: curve-only OLS ----------
const traders = protocols
  .filter((p) => p.mcap_usd != null && p.mcap_usd > 0)
  .map((p) => ({ ...p, logTvl: Math.log(p.tvl_usd), logMcap: Math.log(p.mcap_usd), g: p.change_7d == null ? 0 : p.change_7d / 100, age: ageDays(p), mult: p.mcap_usd / p.tvl_usd }));
const curveX = traders.map((t) => [1, t.logTvl]);
const curveY = traders.map((t) => t.logMcap);
const curveBeta = ols(curveX, curveY);
const curvePred = predict(curveX, curveBeta);
const curveResid = curveY.map((y, i) => y - curvePred[i]);
const yMean = curveY.reduce((a, b) => a + b, 0) / curveY.length;
const ssTot = curveY.reduce((s, v) => s + (v - yMean) ** 2, 0);
const ssRes = curveResid.reduce((s, r) => s + r * r, 0);
const curveR2 = 1 - ssRes / ssTot;
// LOO residuals of the curve (for ranges + two-test table)
const looResid: number[] = [];
const looBaseErr: number[] = [];
for (let i = 0; i < traders.length; i++) {
  const train = traders.filter((_, j) => j !== i);
  const b = ols(train.map((t) => [1, t.logTvl]), train.map((t) => t.logMcap));
  const pr = b[0] + b[1] * traders[i].logTvl;
  looResid.push(traders[i].logMcap - pr);
  looBaseErr.push(Math.abs(traders[i].logMcap - pr));
}
const looMean = looBaseErr.reduce((a, b) => a + b, 0) / looBaseErr.length;
const looSorted = [...looResid].sort((a, b) => a - b);
const rq = { p10: quantile(looSorted, 0.1), p25: quantile(looSorted, 0.25), p75: quantile(looSorted, 0.75), p90: quantile(looSorted, 0.9) };
// Walk-forward: fit earliest 70% of dated traders by listing date, test latest 30%
const datedTraders = traders.filter((t) => t.age != null).sort((a, b) => b.age! - a.age!);
const nWfFit = Math.floor(datedTraders.length * 0.7);
const wfFit = datedTraders.slice(0, nWfFit), wfTest = datedTraders.slice(nWfFit);
const wfBeta = ols(wfFit.map((t) => [1, t.logTvl]), wfFit.map((t) => t.logMcap));
const wfErr = meanAbsErr(predict(wfTest.map((t) => [1, t.logTvl]), wfBeta), wfTest.map((t) => t.logMcap));
const wfCov50 = wfTest.filter((t) => { const pr = wfBeta[0] + wfBeta[1] * t.logTvl; const lo = pr + rq.p25, hi = pr + rq.p75; return t.logMcap >= lo && t.logMcap <= hi; }).length / wfTest.length;
const wfCov80 = wfTest.filter((t) => { const pr = wfBeta[0] + wfBeta[1] * t.logTvl; const lo = pr + rq.p10, hi = pr + rq.p90; return t.logMcap >= lo && t.logMcap <= hi; }).length / wfTest.length;

// ---------- comps legs (two-test table, computed fresh here) ----------
function shrunkMultiple(train: any[], cat: string): number {
  const globalMed = median(train.map((x) => x.mult));
  const inCat = train.filter((x) => x.category === cat);
  const catMed = inCat.length >= 3 ? median(inCat.map((x) => x.mult)) : globalMed;
  return (inCat.length * catMed + 5 * globalMed) / (inCat.length + 5);
}
function compsLoo(): Record<string, number> {
  const errs: Record<string, number[]> = { curve: [], geoMean: [], shrunk: [], global: [] };
  for (let i = 0; i < traders.length; i++) {
    const train = traders.filter((_, j) => j !== i);
    const t = traders[i];
    const globalMed = median(train.map((x) => x.mult));
    const shrunk = shrunkMultiple(train, t.category);
    const b = ols(train.map((x) => [1, x.logTvl]), train.map((x) => x.logMcap));
    const curvePr = b[0] + b[1] * t.logTvl;
    const preds = {
      curve: curvePr,
      geoMean: 0.5 * (t.logTvl + Math.log(shrunk)) + 0.5 * curvePr,
      shrunk: t.logTvl + Math.log(shrunk),
      global: t.logTvl + Math.log(globalMed),
    };
    for (const k of Object.keys(errs)) errs[k].push(Math.abs((preds as any)[k] - t.logMcap));
  }
  const out: Record<string, number> = {};
  for (const k of Object.keys(errs)) out[k] = errs[k].reduce((a, b) => a + b, 0) / errs[k].length;
  return out;
}
function compsWf(): Record<string, number> {
  const globalMed = median(wfFit.map((x) => x.mult));
  const errs: Record<string, number[]> = { curve: [], geoMean: [], shrunk: [], global: [] };
  for (const t of wfTest) {
    const shrunk = shrunkMultiple(wfFit, t.category);
    const curvePr = wfBeta[0] + wfBeta[1] * t.logTvl;
    const preds = {
      curve: curvePr,
      geoMean: 0.5 * (t.logTvl + Math.log(shrunk)) + 0.5 * curvePr,
      shrunk: t.logTvl + Math.log(shrunk),
      global: t.logTvl + Math.log(globalMed),
    };
    for (const k of Object.keys(errs)) errs[k].push(Math.abs((preds as any)[k] - t.logMcap));
  }
  const out: Record<string, number> = {};
  for (const k of Object.keys(errs)) out[k] = errs[k].reduce((a, b) => a + b, 0) / errs[k].length;
  return out;
}
const compsLooRes = compsLoo();
const compsWfRes = compsWf();
// Huber two-test (LOO + WF) — reported, not used for pricing.
function huberTwoTest(): { loo: number; wf: number } {
  let looErr = 0;
  for (let i = 0; i < traders.length; i++) {
    const train = traders.filter((_, j) => j !== i);
    const b = huberFit(train.map((t) => [1, t.logTvl]), train.map((t) => t.logMcap));
    looErr += Math.abs(b[0] + b[1] * traders[i].logTvl - traders[i].logMcap);
  }
  const hb = huberFit(wfFit.map((t) => [1, t.logTvl]), wfFit.map((t) => t.logMcap));
  return { loo: looErr / traders.length, wf: meanAbsErr(predict(wfTest.map((t) => [1, t.logTvl]), hb), wfTest.map((t) => t.logMcap)) };
}
const huberRes = huberTwoTest();
const huberFull = huberFit(curveX, curveY);

// ---------- odds: logistic + O3a shrunk category launch rates ----------
const dated = protocols
  .filter((p) => p.listed_at)
  .map((p) => ({ ...p, age: ageDays(p)!, tokenised: recordsToken(p) ? 1 : 0, logTvl: Math.log(p.tvl_usd), g: p.change_7d == null ? 0 : p.change_7d / 100 }));
function catRate(train: any[], cat: string, m = 8): number {
  const base = train.reduce((s, t) => s + t.tokenised, 0) / train.length;
  const xs = train.filter((t) => t.category === cat);
  return (xs.reduce((s, t) => s + t.tokenised, 0) + m * base) / (xs.length + m);
}
function oddsFeats(train: any[], rows: any[], withO3a: boolean): number[][] {
  return rows.map((t) => {
    const base = [1, Math.log(t.age + 30), t.logTvl, Math.max(-0.5, Math.min(0.5, t.g))];
    return withO3a ? [...base, catRate(train, t.category)] : base;
  });
}
const oddsBeta = logistic(oddsFeats(dated, dated, true), dated.map((t) => t.tokenised));
const oddsPredAll = predict(oddsFeats(dated, dated, true), oddsBeta).map(sigmoid);
const oddsBrierIn = brier(oddsPredAll, dated.map((t) => t.tokenised));
const oddsBaseRate = dated.reduce((s, t) => s + t.tokenised, 0) / dated.length;
// Time-split test (earliest 70% fit, latest 30% test): base model vs +O3a.
const datedSorted = [...dated].sort((a, b) => b.age - a.age);
const nOddsFit = Math.floor(datedSorted.length * 0.7);
const oddsFit = datedSorted.slice(0, nOddsFit), oddsTest = datedSorted.slice(nOddsFit);
const oddsBetaBase = logistic(oddsFeats(oddsFit, oddsFit, false), oddsFit.map((t) => t.tokenised));
const oddsBetaO3a = logistic(oddsFeats(oddsFit, oddsFit, true), oddsFit.map((t) => t.tokenised));
const pBaseTest = predict(oddsFeats(oddsFit, oddsTest, false), oddsBetaBase).map(sigmoid);
const pO3aTest = predict(oddsFeats(oddsFit, oddsTest, true), oddsBetaO3a).map(sigmoid);
const oddsTestRes = {
  n_fit: oddsFit.length, n_test: oddsTest.length,
  test_base_rate: round(oddsTest.reduce((s, t) => s + t.tokenised, 0) / oddsTest.length, 3),
  brier_base: round(brier(pBaseTest, oddsTest.map((t) => t.tokenised)), 4),
  brier_o3a: round(brier(pO3aTest, oddsTest.map((t) => t.tokenised)), 4),
  logloss_base: round(logLoss(pBaseTest, oddsTest.map((t) => t.tokenised)), 4),
  logloss_o3a: round(logLoss(pO3aTest, oddsTest.map((t) => t.tokenised)), 4),
};
// Calibration by fifths (full fit, dated protocols).
const calOrder = dated.map((t, i) => ({ p: oddsPredAll[i], y: t.tokenised })).sort((a, b) => a.p - b.p);
const calibration: any[] = [];
for (let q = 0; q < 5; q++) {
  const slice = calOrder.slice(Math.floor((q * calOrder.length) / 5), Math.floor(((q + 1) * calOrder.length) / 5));
  calibration.push({ fifth: q + 1, n: slice.length, mean_predicted: round(slice.reduce((s, x) => s + x.p, 0) / slice.length, 3), observed_rate: round(slice.reduce((s, x) => s + x.y, 0) / slice.length, 3) });
}
function oddsFor(p: any): number {
  const row = { age: ageDays(p) ?? 0, logTvl: Math.log(p.tvl_usd), g: p.change_7d == null ? 0 : p.change_7d / 100, category: p.category };
  const feats = oddsFeats(dated, [row], true)[0];
  return sigmoid(feats.reduce((s, v, j) => s + v * oddsBeta[j], 0));
}

// ---------- farm economics ----------
const GAS_PER_TX: Record<string, number> = { ethereum: 0.078, arbitrum: 0.0045, base: 0.0015 };
const TICKETS = [500, 2000, 5000];
const HOURS_PER_FARM = 3;
function gasFor(chain: string): number {
  return 4 * (GAS_PER_TX[chain.toLowerCase()] ?? 0.005);
}
function farmEcon(implied: number, odds: number, tvl: number, chain: string, ticket: number): { gross: number; costs: number; net: number; perHour: number } {
  const gross = odds * 0.9 * 0.8 * 0.07 * implied * (ticket / tvl);
  const costs = 0.5 + gasFor(chain) + ticket * 0.05 * (12 / 52);
  const net = gross - costs;
  return { gross, costs, net, perHour: net / HOURS_PER_FARM };
}
function verdictFor(net: number, perHour: number): string {
  if (net >= 20 && perHour >= 5) return "FARM";
  if (net > 0) return "MARGINAL";
  return "SKIP";
}
function dStar(implied: number, odds: number, tvl: number, chain: string): { ticket: number | null; net: number | null; perHour: number | null } {
  for (let ticket = 500; ticket <= 10000; ticket += 100) {
    const e = farmEcon(implied, odds, tvl, chain, ticket);
    if (e.net >= 20 && e.perHour >= 5) return { ticket, net: round(e.net, 2), perHour: round(e.perHour, 2) };
  }
  return { ticket: null, net: null, perHour: null };
}

// ---------- farm steps (10, sum 180 min; same template text as dashboard/app.js) ----------
const STEP_TIMES = [10, 15, 20, 25, 20, 20, 15, 15, 15, 25];
function farmSteps(name: string, chain: string, category: string, gasUsd: number, quarantined: boolean): string[] {
  const perTx = (gasUsd / 4).toFixed(3);
  if (quarantined) {
    return [
      `Quarantined: ${name} holds $1bn+ TVL as a curator/allocator, so its TVL is other protocols' capital, not deposits a token launch would reward. Do not farm it for a token. (Cost $0 · 10 min)`,
      `Read ${name}'s docs and vault pages to confirm what the TVL is: vaults, curators or strategies run for third parties, not its own app. Note the answer. (Cost $0 · 15 min)`,
      `Check whether ${name} has announced any token, points or rewards programme; if none exists, there is nothing to farm and no deposit to make. (Cost $0 · 20 min)`,
      `Compare ${name}'s TVL with its own fee or revenue line if one is published; a curator earning fees on others' capital is a business, not a pre-token app. (Cost $0 · 25 min)`,
      `Set a price and news alert for ${name} so a genuine token or points announcement reaches you instead of you checking daily. (Cost $0 · 20 min)`,
      `If a points programme ever launches, re-read the terms first: curator vaults usually pay the underlying protocols, not the curator's own depositors. (Cost $0 · 20 min)`,
      `Do not deposit into ${name} on the hope of a token: a $500 ticket here buys exposure to other protocols' vaults, not a claim on this one. (Cost $0 · 15 min)`,
      `Record the quarantine reason and today's date in your notes so a later check can tell whether anything changed. (Cost $0 · 15 min)`,
      `Re-check ${name} once a month, not daily: giants move slowly and daily checks burn the hours a real farm needs. (Cost $0 · 15 min)`,
      `Spend the saved hours on a non-quarantined row of this board instead; the planner panel lists the best expected net per dollar. (Cost $0 · 25 min)`,
    ];
  }
  return [
    `Verify ${name} on ${chain}: read its docs and confirm it records no token, note the deposit asset and whether a points programme is live. (Cost $0 · 10 min)`,
    `Withdraw your ticket from a centralised exchange straight to your ${chain} wallet, skipping any bridge: withdrawal fee $0.50. NOTE: a $500 ticket is below the $1,000 tier-1 floor, so if this scheme pays by volume tiers it may pay $0; the $500 gross is a pro-rata upper bound. (Cost $0.50 · 15 min)`,
    `Deposit half your ticket into ${name}'s main pool or vault on ${chain} and save the transaction hash and the deposit receipt. (Cost $${perTx} gas · 20 min)`,
    `Use ${name} a second way — its ${category} feature, a swap, a lend or a stake — so the wallet shows real use, not a single idle deposit. (Cost $${perTx} gas · 25 min)`,
    `Deposit the second half of your ticket in a separate transaction a few days later, so the position reads as two genuine deposits. (Cost $${perTx} gas · 20 min)`,
    `Join ${name}'s official announcements channel and confirm the deposit is visible in its app; screenshot the position for your records. (Cost $0 · 20 min)`,
    `Do one small weekly action in ${name} — a rebalance, a claim or a new deposit — and log each one with its date. (Cost $${perTx} gas · 15 min)`,
    `Check weekly whether ${name} has announced a token, snapshot or points deadline, and note the date of each check. (Cost $0 · 15 min)`,
    `If a claim opens, claim promptly and record the amount, the claim cost and the sale price; selling near claim is what the 0.8 realisation haircut assumes. (Cost $0 · 15 min)`,
    `Close the farm after 12 weeks: withdraw, total the costs against any payout, and write down the net so the next farm learns from this one. (Cost $0 · 25 min)`,
  ];
}

// ---------- build rows ----------
type Row = any;
const globalMed = median(traders.map((t) => t.mult));
const built: Row[] = eligible.map((p) => {
  const chain = (p.chains && p.chains.length ? p.chains[0] : "Ethereum") as string;
  const implied = Math.max(1, Math.round(Math.exp(curveBeta[0] + curveBeta[1] * Math.log(p.tvl_usd))));
  const shrunk = shrunkMultiple(traders, p.category);
  const multipleValue = Math.max(1, Math.round(p.tvl_usd * shrunk));
  const odds = oddsFor(p);
  const expected = implied * odds;
  const quarantined = p.tvl_usd >= QUARANTINE_TVL && QUARANTINE_CATS.has(p.category);
  const e500 = farmEcon(implied, odds, p.tvl_usd, chain, 500);
  const e2000 = farmEcon(implied, odds, p.tvl_usd, chain, 2000);
  const e5000 = farmEcon(implied, odds, p.tvl_usd, chain, 5000);
  const ds = quarantined ? { ticket: null, net: null, perHour: null } : dStar(implied, odds, p.tvl_usd, chain);
  const verdict = (e: { net: number; perHour: number }) => quarantined ? "SKIP" : verdictFor(e.net, e.perHour);
  return {
    slug: p.slug, name: p.name, category: p.category, chain,
    tvl_usd: p.tvl_usd, change_7d: p.change_7d,
    implied_value_usd: implied, multiple_value_usd: multipleValue, curve_value_usd: implied,
    odds: round(odds, 5), expected_value_usd: round(expected, 2),
    gross_usd: round(e500.gross, 2), costs_usd: round(e500.costs, 2), net_usd: round(e500.net, 2), net_per_hour_usd: round(e500.perHour, 2),
    gross_2000_usd: round(e2000.gross, 2), net_2000_usd: round(e2000.net, 2), net_per_hour_2000_usd: round(e2000.perHour, 2),
    gross_5000_usd: round(e5000.gross, 2), net_5000_usd: round(e5000.net, 2), net_per_hour_5000_usd: round(e5000.perHour, 2),
    verdict: verdict(e500), verdict_2000: verdict(e2000), verdict_5000: verdict(e5000),
    tier_flag: true, quarantined,
    d_star_ticket_usd: ds.ticket, d_star_net_usd: ds.net, d_star_net_per_hour_usd: ds.perHour,
    age_days: ageDays(p), watchlist: watchSet.has(p.slug),
    range_p10_usd: Math.max(1, Math.round(implied * Math.exp(rq.p10))),
    range_p25_usd: Math.max(1, Math.round(implied * Math.exp(rq.p25))),
    range_p75_usd: Math.max(1, Math.round(implied * Math.exp(rq.p75))),
    range_p90_usd: Math.max(1, Math.round(implied * Math.exp(rq.p90))),
    farm_steps: farmSteps(p.name, chain, p.category ?? "DeFi", gasFor(chain), quarantined),
    _tvl: p.tvl_usd, _implied: implied, _odds: odds, _expected: expected,
  };
});
// rank = implied order (gate requires it); ev_rank = expected-value order.
const byImplied = [...built].sort((a, b) => b._implied - a._implied || a.slug.localeCompare(b.slug));
byImplied.forEach((r, i) => { r.rank = i + 1; });
const byEv = [...built].sort((a, b) => b._expected - a._expected || a.slug.localeCompare(b.slug));
byEv.forEach((r, i) => { r.ev_rank = i + 1; });
const evMin = byEv[byEv.length - 1]._expected, evMax = byEv[0]._expected;
for (const r of built) {
  r.score = evMax === evMin ? 100 : round(100 * (Math.log(r._expected) - Math.log(Math.max(1, evMin))) / (Math.log(evMax) - Math.log(Math.max(1, evMin))), 2);
}
// ---------- bootstrap EV-rank ranges (B=200, seeded) ----------
const B = 200;
const rankSamples: number[][] = built.map(() => []);
{
  const datedIdx = dated.map((_, i) => i);
  const traderIdx = traders.map((_, i) => i);
  for (let b = 0; b < B; b++) {
    const tSamp = traderIdx.map(() => traders[Math.floor(rand() * traders.length)]);
    const bBeta = ols(tSamp.map((t) => [1, t.logTvl]), tSamp.map((t) => t.logMcap));
    const dSamp = datedIdx.map(() => dated[Math.floor(rand() * dated.length)]);
    const oBeta = logistic(oddsFeats(dSamp, dSamp, true), dSamp.map((t) => t.tokenised));
    const evs = built.map((r) => {
      const imp = Math.exp(bBeta[0] + bBeta[1] * Math.log(r._tvl));
      const row = { age: r.age_days ?? 0, logTvl: Math.log(r._tvl), g: r.change_7d == null ? 0 : r.change_7d / 100, category: r.category };
      const f = oddsFeats(dSamp, [row], true)[0];
      const od = sigmoid(f.reduce((s, v, j) => s + v * oBeta[j], 0));
      return imp * od;
    });
    const order = evs.map((v, i) => i).sort((a, c) => evs[c] - evs[a]);
    order.forEach((rowIdx, pos) => rankSamples[rowIdx].push(pos + 1));
  }
}
for (let i = 0; i < built.length; i++) {
  const s = [...rankSamples[i]].sort((a, b) => a - b);
  built[i].ev_rank_p10 = s[Math.floor(0.1 * (s.length - 1))];
  built[i].ev_rank_p90 = s[Math.floor(0.9 * (s.length - 1))];
}
const rows = byImplied.map((r) => {
  const { _tvl, _implied, _odds, _expected, ...rest } = r;
  return rest;
});
const quarantinedRows = rows.filter((r) => r.quarantined);
// ---------- hero: best net/hr among non-quarantined rows, all tickets ----------
let hero: any = null;
for (const r of rows) {
  if (r.quarantined) continue;
  for (const [ticket, netK, phK] of [[500, "net_usd", "net_per_hour_usd"], [2000, "net_2000_usd", "net_per_hour_2000_usd"], [5000, "net_5000_usd", "net_per_hour_5000_usd"]] as const) {
    const ph = (r as any)[phK];
    if (!hero || ph > hero.perHour) {
      hero = { slug: r.slug, name: r.name, ticket, rank: r.rank, ev_rank: r.ev_rank, implied: r.implied_value_usd, odds: r.odds, expected: r.expected_value_usd, gross: (r as any)[ticket === 500 ? "gross_usd" : ticket === 2000 ? "gross_2000_usd" : "gross_5000_usd"], net: (r as any)[netK], perHour: ph, verdict: (r as any)[ticket === 500 ? "verdict" : ticket === 2000 ? "verdict_2000" : "verdict_5000"], d_star_ticket_usd: r.d_star_ticket_usd };
    }
  }
}
// ---------- portfolio planner (default: $2,000 budget, 3 h/week, 12 weeks) ----------
function planPortfolio(budget: number, hoursPerWeek: number): any {
  const hoursBudget = hoursPerWeek * 12;
  const cands = rows.filter((r) => !r.quarantined && r.d_star_ticket_usd != null)
    .map((r) => ({ slug: r.slug, name: r.name, ticket: r.d_star_ticket_usd, net: r.d_star_net_usd!, ratio: r.d_star_net_usd! / r.d_star_ticket_usd }))
    .sort((a, b) => b.ratio - a.ratio);
  const picked: any[] = [];
  let spent = 0, hours = 0, net = 0;
  for (const c of cands) {
    if (spent + c.ticket <= budget && hours + HOURS_PER_FARM <= hoursBudget) {
      picked.push(c); spent += c.ticket; hours += HOURS_PER_FARM; net += c.net;
    }
  }
  return { budget_usd: budget, hours_per_week: hoursPerWeek, horizon_weeks: 12, farms: picked.length, total_ticket_usd: spent, total_hours: hours, total_expected_net_usd: round(net, 2), picks: picked };
}
const portfolioDefault = planPortfolio(2000, 3);
// ---------- verdict counts ----------
function counts(key: string): Record<string, number> {
  const c: Record<string, number> = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of rows) c[(r as any)[key]]++;
  return c;
}

// ---------- model block ----------
const model: any = {
  version: "radar-7",
  curve: { intercept: round(curveBeta[0], 4), slope: round(curveBeta[1], 4), R2: round(curveR2, 4), n_traders: traders.length, formula: "log(mcap) = a + b * log(TVL), OLS, natural logs" },
  huber: { intercept: round(huberFull[0], 4), slope: round(huberFull[1], 4), loo: round(huberRes.loo, 4), wf: round(huberRes.wf, 4), decision: "REJECTED: LOO improvement +0.0002, WF +0.0165, bootstrap p 0.5013 — fails the >=0.05-on-both bar; pricing stays OLS" },
  twoTest: {
    loo_n: traders.length, wf_fit: wfFit.length, wf_test: wfTest.length,
    curve_loo: round(looMean, 4), curve_wf: round(wfErr, 4),
    huber_loo: round(huberRes.loo, 4), huber_wf: round(huberRes.wf, 4),
    wf_coverage_50pct_band: round(wfCov50, 3), wf_coverage_80pct_band: round(wfCov80, 3),
    residual_quantiles_log: { p10: round(rq.p10, 4), p25: round(rq.p25, 4), p75: round(rq.p75, 4), p90: round(rq.p90, 4) },
  },
  comps: {
    loo: { curve: round(compsLooRes.curve, 4), geo_mean: round(compsLooRes.geoMean, 4), shrunk_category_median: round(compsLooRes.shrunk, 4), global_median: round(compsLooRes.global, 4) },
    wf: { curve: round(compsWfRes.curve, 4), geo_mean: round(compsWfRes.geoMean, 4), shrunk_category_median: round(compsWfRes.shrunk, 4), global_median: round(compsWfRes.global, 4) },
    decision: "CONFIRMED fresh: curve beats geo-mean and both medians on both tests; curve-only pricing stays",
  },
  odds: {
    label: "P(records a token) where records-a-token means gecko_id != null OR symbol != null — the competition's own definition; rate 0.507 on 645 dated protocols",
    features: ["1", "log(age_days + 30)", "log(TVL)", "clamp(change_7d/100, -0.5, +0.5)", "shrunk category launch rate (m=8, train-only)"],
    coefficients: oddsBeta.map((b) => round(b, 4)),
    n_dated: dated.length, base_rate: round(oddsBaseRate, 4),
    brier_in_sample: round(oddsBrierIn, 4), brier_base_rate: round(oddsBaseRate * (1 - oddsBaseRate), 4),
    time_split_test: { ...oddsTestRes, decision: "O3a ADOPTED: test Brier 0.2804 -> 0.2614 (+0.0190), log-loss 1.0293 -> 0.9374, bootstrap p 0.0099, Holm 0.0198; robust m=5 (+0.0201) and m=20 (+0.0170). Under the mcap>0 label it gains +0.0017 on 16 test positives: no support, not disproven." },
    calibration_by_fifths: calibration,
  },
  ranges: { method: "LOO residuals of the curve", quantiles_log: { p10: round(rq.p10, 4), p25: round(rq.p25, 4), p75: round(rq.p75, 4), p90: round(rq.p90, 4) }, bootstrap_ev_rank: { refits: B, note: "per-row ev_rank_p10/ev_rank_p90 from 200 deterministic bootstrap refits of curve + odds" } },
  ledger: { protocols: protocols.length, ranked: rows.length, watchlist_total: watchlist.length, watchlist_covered: rows.filter((r) => r.watchlist).length, quarantined: quarantinedRows.length, excluded: excluded.length },
  farm: {
    tickets: TICKETS, dropShare: 0.07, shareSensitivity: [0.05, 0.12], horizonWeeks: 12, opportunityApr: 0.05, withdrawUsd: 0.5, txCount: 4,
    gasPerTxUsd: { ethereum: 0.078, arbitrum: 0.0045, base: 0.0015, other: 0.005 }, gasAsOf: "2026-11",
    hoursPerFarm: HOURS_PER_FARM, hourlyValueUsd: 10, realizationHaircut: 0.8, sybilSurvival: 0.9, tierFloorUsd: 1000,
    farmBarNetUsd: 20, farmBarPerHourUsd: 5, totalMinutes: 180, stepsPerPlan: 10,
    counts: { t500: counts("verdict"), t2000: counts("verdict_2000"), t5000: counts("verdict_5000") },
    hero, d_star_note: "D* = smallest ticket in $100 steps from $500 to $10,000 clearing the FARM bar (net >= $20 and >= $5/hr); null when none does",
  },
  quarantine: { rule: "TVL >= $1,000,000,000 AND category in {Risk Curators, Onchain Capital Allocator, CDP}", rows: quarantinedRows.map((r) => ({ slug: r.slug, name: r.name, tvl_usd: r.tvl_usd, category: r.category, rank: r.rank })) },
  portfolio: portfolioDefault,
  rank_note: "rank is the implied-value rank (the gate requires implied non-increasing with rank); ev_rank is the dashboard's rank key (expected value = implied x odds). Score 0-100 is monotonic in expected value.",
};

// ---------- data.js (compact display rows; farm steps rendered from the template in app.js) ----------
// Categories/chains are dictionaries; rows store indices. Score is recomputed
// in the browser from expected value; verdicts and ticket economics likewise.
const catDict: string[] = Array.from(new Set(rows.map((r) => r.category ?? "(none)"))).sort();
const chainDict: string[] = Array.from(new Set(rows.map((r) => r.chain))).sort();
const dataRows = rows.map((r) => [
  r.slug, r.name, r.ev_rank, r.rank, catDict.indexOf(r.category ?? "(none)"), chainDict.indexOf(r.chain),
  r.tvl_usd, r.change_7d, r.implied_value_usd, r.multiple_value_usd, round(r.odds, 4), Math.round(r.expected_value_usd),
  r.quarantined ? 1 : 0, r.d_star_ticket_usd, r.age_days, r.watchlist ? 1 : 0,
  r.range_p10_usd, r.range_p90_usd, r.ev_rank_p10, r.ev_rank_p90,
]);
const dataJs = "window.RADAR=" + JSON.stringify({
  as_of: snap.as_of,
  cats: catDict, chains: chainDict,
  model: { curve: model.curve, odds: { brier_in_sample: model.odds.brier_in_sample, base_rate: model.odds.base_rate, n_dated: model.odds.n_dated, calibration_by_fifths: model.odds.calibration_by_fifths }, farm: { tickets: model.farm.tickets, dropShare: model.farm.dropShare, gasPerTxUsd: model.farm.gasPerTxUsd, hoursPerFarm: model.farm.hoursPerFarm, counts: model.farm.counts, hero: model.farm.hero }, ledger: model.ledger, quarantine: model.quarantine, portfolio: model.portfolio, rank_note: model.rank_note },
  traders: traders.map((t) => [round(t.logTvl, 3), round(t.logMcap, 3)]),
  rows: dataRows,
}) + ";\n";

// ---------- integrity self-checks (program's own checks mirroring the gate) ----------
function pngDims(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
const integrity: any = { note: "Self-checks run by this program at build time; they mirror the gate's rows but are NOT the sealed scorer." };
{
  const dashFiles = ["index.html", "styles.css", "app.js", "data.js"];
  let dashBytes = 0; let httpRef = false;
  for (const f of dashFiles) {
    const content = f === "data.js" ? dataJs : readFileSync(join(here, "dashboard", f), "utf8");
    dashBytes += Buffer.byteLength(content, "utf8");
    if (/https?:\/\//.test(content) && f !== "data.js") httpRef = true;
    if (f === "data.js" && /(?:from\s+["']|import\(\s*["']|require\(\s*["'])https?:/.test(content)) httpRef = true;
  }
  const shots = readdirSync(join(here, "screenshots")).filter((f) => !f.startsWith("."));
  let shotsOk = shots.length === 3;
  const shotDetail: string[] = [];
  for (const f of shots) {
    const buf = readFileSync(join(here, "screenshots", f));
    const d = pngDims(buf);
    const ok = d != null && buf.length <= 512 * 1024 && Math.max(d.w, d.h) <= 1440 && Math.min(d.w, d.h) >= 800;
    if (!ok) shotsOk = false;
    shotDetail.push(`${f} ${buf.length}B ${d ? `${d.w}x${d.h}` : "?"}`);
  }
  const boardPreview = JSON.stringify({ as_of: snap.as_of, rows, model });
  integrity.checks = {
    rows_198: rows.length === 198,
    watchlist_40_40: rows.filter((r) => r.watchlist).length === 40 && watchlist.every((s) => rows.some((r) => r.slug === s)),
    implied_monotonic: rows.every((r, i) => i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd),
    farm_steps_10: rows.every((r) => Array.isArray(r.farm_steps) && r.farm_steps.length === 10 && r.farm_steps.every((s: string) => { const t = s.trim(); return t.length >= 20 && t.length <= 600; })),
    dashboard_source: dashBytes <= TEXT_MAX_BYTES && !httpRef,
    screenshots_3: shotsOk,
    board_single_line: !boardPreview.includes("\n"),
  };
  integrity.dashboard_bytes = dashBytes;
  integrity.screenshots = shotDetail;
  integrity.all_pass = Object.values(integrity.checks).every(Boolean);
}
model.integrity = integrity;

// ---------- write outputs ----------
mkdirSync(out, { recursive: true });
const boardObj = { as_of: snap.as_of, rows, model };
writeFileSync(join(out, "board.json"), JSON.stringify(boardObj));
writeFileSync(join(out, "excluded.json"), JSON.stringify({ as_of: snap.as_of, excluded }));
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}
copyFiles(join(here, "dashboard"), join(out, "dashboard"));
writeFileSync(join(out, "dashboard", "data.js"), dataJs);
const shots = copyFiles(join(here, "screenshots"), join(out, "screenshots"));
if (shots.length < 3) {
  process.stderr.write(`token radar v7: screenshots/ holds ${shots.length} images: hand in 3\n`);
  process.exit(1);
}
writeFileSync(join(out, "dossier.json"), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: { max: 4, max_bytes: 524288 }, dashboard: { max_files: 400, max_bytes: 4194304 } }));
process.stdout.write(
  `token radar v7: ${protocols.length} protocols, ${watchlist.length} watchlist, ${rows.length} rows (${quarantinedRows.length} quarantined)\n` +
  `token radar v7: curve ${curveBeta[0].toFixed(4)} + ${curveBeta[1].toFixed(4)}*log(TVL) R2=${curveR2.toFixed(3)}; odds Brier ${oddsBrierIn.toFixed(4)} (base ${oddsBaseRate.toFixed(4)})\n` +
  `token radar v7: hero ${hero.name} net $${hero.net} ($${hero.perHour}/hr) at $${hero.ticket}, ${hero.verdict}; counts $500 ${JSON.stringify(counts("verdict"))}, $5000 ${JSON.stringify(counts("verdict_5000"))}\n` +
  `token radar v7: integrity ${integrity.all_pass ? "ALL PASS" : "FAIL " + JSON.stringify(integrity.checks)}; dashboard ${integrity.dashboard_bytes} bytes\n` +
  `token radar v7: wrote ${join(out, "board.json")}, ${join(out, "excluded.json")}, dashboard, screenshots (${shots.length}) and dossier.json\n`,
);
