// lib/fit.ts — the value model, estimated on the snapshot itself.
//
// No protocol is named anywhere in this file. Every number comes from the snapshot's own
// fields, and every term earns its place with a held-out test the model never sees:
//
//   comparables  protocols that record a token (mcap_usd > 0) with positive TVL, minus the
//                categories the house rule never ranks (lib/model.ts, isRankable).
//   size curve   least-squares line  log10(mcap) = intercept + slope * log10(tvl).
//                The value if a protocol launches is 10^(intercept + slope * log10(tvl)).
//   corrections  an age term and a 7-day-growth term, each fitted as a slope on the curve's
//                log residual. Each is kept only if a leave-one-out holdout — refit without
//                the row, predict it, error = max(pred/true, true/pred), median over rows —
//                beats the model without it. The fixed multiple (median mcap/tvl) is the
//                baseline the curve must beat.
//   token odds   among protocols with a listed_at, the share that record a token. Two age
//                models compete leave-one-out: the coarse bands, and a logistic on log10(age).
//                The logistic is kept only if its held-out Brier is lower; an unknown age
//                takes the overall share either way.
//
// Everything is ordinary arithmetic on the snapshot, so two runs write the same bytes.

import { EXCLUDED_CATEGORY, ageDays } from './model.ts';
import type { SnapshotProtocol } from './model.ts';

/** A term of the model, with its held-out median error and whether the data kept it. */
export interface FitTerm {
  name: string;
  heldout_error: number;
  kept: boolean;
}

/** One age band's token share, counted over the snapshot's protocols. */
export interface OddsBand {
  label: string;
  from_days: number;
  to_days: number | null;
  protocols: number;
  with_token: number;
  odds: number;
}

/** Which age-odds model the holdout test kept, with the logistic coefficients when kept. */
export interface OddsModel {
  kind: 'bands' | 'age-logistic';
  b0: number;
  b1: number;
  floor_days: number;
}

/** Leave-one-out calibration of the kept odds model over the listed peers. */
export interface OddsCalibration {
  peers: number;
  positives: number;
  auc: number;
  brier: number;
  base_brier: number;
}

/** Log10 edges of the value band, from the leave-one-out residuals of the kept model. */
export interface ValueRange {
  q10: number;
  q25: number;
  q75: number;
  q90: number;
}

/** Walk-forward coverage of the printed bands: fit on half the comparables, test on the other. */
export interface RangeHonesty {
  train: number;
  test: number;
  measured50: number;
  measured80: number;
}

/** The estimated model. The dashboard shows it; impliedFor() applies it. */
export interface FittedModel {
  comparable_count: number;
  intercept: number;
  slope: number;
  age_slope: number;
  growth_slope: number;
  multiple: number;
  terms: FitTerm[];
  bands: OddsBand[];
  odds: OddsModel;
  calibration: OddsCalibration;
  value_range: ValueRange;
  range_honesty: RangeHonesty | null;
  odds_unknown_age: number;
  unknown_age_days: number;
  age_range_days: number;
  growth_scale: number;
  growth_floor: number;
  growth_cap: number;
}

/** One comparable protocol, reduced to the fields the fit reads. */
interface Comparable {
  slug: string;
  name: string;
  tvl_usd: number;
  mcap_usd: number;
  age_days: number | null;
  change_7d: number;
}

/** One pre-token protocol, reduced to the fields impliedFor() reads. */
export interface ScoringInput {
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
}

/** The per-protocol breakdown the row detail renders: TVL, then curve, then odds. */
export interface ImpliedBreakdown {
  age: number | null;
  age_var: number;
  growth_var: number;
  curve_value: number;
  band_label: string;
  odds: number;
  implied: number;
  range_low: number;
  range_high: number;
}

/** Days of age the model assumes when the snapshot has no listed_at. */
export const UNKNOWN_AGE_DAYS = 420;
/** Age is squashed over this many days, so a four-year-old protocol is not an outlier. */
export const AGE_RANGE_DAYS = 1460;
/** The growth squash scale, in per cent of weekly TVL change. */
export const GROWTH_SCALE = 28;
/** Weekly change is clamped to this many per cent before the squash. */
export const GROWTH_FLOOR = -50;
export const GROWTH_CAP = 80;
/** Age floor of the logistic odds coordinate: a same-day listing is not a log of zero. */
export const ODDS_FLOOR_DAYS = 7;

const BANDS: Array<{ label: string; from: number; to: number | null }> = [
  { label: 'under 1 year', from: 0, to: 365 },
  { label: '1-2 years', from: 365, to: 730 },
  { label: '2-3 years', from: 730, to: 1095 },
  { label: 'over 3 years', from: 1095, to: null },
];

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** x / (1 + |x|): bounded, odd, and smooth through zero. */
export function squash(x: number): number {
  return x / (1 + Math.abs(x));
}

/** The growth coordinate: weekly change in per cent, clamped, scaled, squashed. */
export function growthVar(change7d: number | null): number {
  return squash(clamp(change7d ?? 0, GROWTH_FLOOR, GROWTH_CAP) / GROWTH_SCALE);
}

/** The age coordinate: days running with no token, squashed over AGE_RANGE_DAYS. */
export function ageVar(ageDaysValue: number | null): number {
  return squash(clamp(ageDaysValue ?? UNKNOWN_AGE_DAYS, 0, AGE_RANGE_DAYS) / AGE_RANGE_DAYS);
}

function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Ordinary least squares slope of ys on xs. */
function ols(xs: number[], ys: number[]): number {
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  return den > 0 ? num / den : 0;
}

interface Line {
  intercept: number;
  slope: number;
}

/** The least-squares line log10(mcap) on log10(tvl) through `rows`. */
function fitLine(rows: Comparable[]): Line {
  const xs = rows.map((r) => Math.log10(r.tvl_usd));
  const ys = rows.map((r) => Math.log10(r.mcap_usd));
  const slope = ols(xs, ys);
  return { intercept: mean(ys) - slope * mean(xs), slope };
}

/** The log of the curve's prediction for one comparable. */
function logCurve(line: Line, tvl: number): number {
  return line.intercept + line.slope * Math.log10(Math.max(tvl, 1));
}

/** Residual slopes of the log mcap on each correction variable, fitted in order. */
function fitCorrections(rows: Comparable[], line: Line, vars: Array<(c: Comparable) => number>): number[] {
  const residuals = rows.map((r) => Math.log10(r.mcap_usd) - logCurve(line, r.tvl_usd));
  const slopes: number[] = [];
  for (let k = 0; k < vars.length; k++) {
    const v = vars[k]!;
    // subtract the corrections already fitted, then take the slope on this one
    const adj = rows.map((r, i) => {
      let sub = residuals[i]!;
      for (let j = 0; j < k; j++) sub -= slopes[j]! * vars[j]!(r);
      return sub;
    });
    slopes.push(ols(rows.map((r) => v(r)), adj));
  }
  return slopes;
}

/**
 * Leave-one-out median error of the model [curve, vars...]: for every comparable, refit the
 * line and the correction slopes without it, predict it, and score max(pred/true, true/pred).
 */
function holdoutError(rows: Comparable[], vars: Array<(c: Comparable) => number>): number {
  const errs: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const held = rows[i]!;
    const others = rows.filter((_, j) => j !== i);
    const line = fitLine(others);
    const slopes = fitCorrections(others, line, vars);
    let logPred = logCurve(line, held.tvl_usd);
    for (let k = 0; k < vars.length; k++) logPred += slopes[k]! * vars[k]!(held);
    const pred = 10 ** logPred;
    errs.push(Math.max(pred / held.mcap_usd, held.mcap_usd / pred));
  }
  return median(errs);
}

/** Per-comparable log10 leave-one-out residuals of the model [curve, vars...]. */
function holdoutLogResiduals(rows: Comparable[], vars: Array<(c: Comparable) => number>): number[] {
  const resid: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const held = rows[i]!;
    const others = rows.filter((_, j) => j !== i);
    const line = fitLine(others);
    const slopes = fitCorrections(others, line, vars);
    let logPred = logCurve(line, held.tvl_usd);
    for (let k = 0; k < vars.length; k++) logPred += slopes[k]! * vars[k]!(held);
    resid.push(logPred - Math.log10(held.mcap_usd));
  }
  return resid;
}

/** The q-quantile of xs, linear interpolation between order statistics. */
function quantile(xs: number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * Walk-forward honesty of the printed bands: fit the model on the first half of the comparables,
 * take the band edges from the training half's own leave-one-out residuals, and count how often
 * the second half's walk-forward predictions land inside them.
 */
function rangeHonesty(rows: Comparable[], vars: Array<(c: Comparable) => number>): RangeHonesty {
  const half = rows.length >> 1;
  const train = rows.slice(0, half);
  const test = rows.slice(half);
  const trainRes = holdoutLogResiduals(train, vars);
  const edges = {
    q10: quantile(trainRes, 0.1),
    q25: quantile(trainRes, 0.25),
    q75: quantile(trainRes, 0.75),
    q90: quantile(trainRes, 0.9),
  };
  const line = fitLine(train);
  const slopes = fitCorrections(train, line, vars);
  let in50 = 0;
  let in80 = 0;
  for (const c of test) {
    let logPred = logCurve(line, c.tvl_usd);
    for (let k = 0; k < vars.length; k++) logPred += slopes[k]! * vars[k]!(c);
    const r = logPred - Math.log10(c.mcap_usd);
    if (r >= edges.q25 && r <= edges.q75) in50++;
    if (r >= edges.q10 && r <= edges.q90) in80++;
  }
  return {
    train: train.length,
    test: test.length,
    measured50: test.length > 0 ? in50 / test.length : 0,
    measured80: test.length > 0 ? in80 / test.length : 0,
  };
}

/** The snapshot's comparables: priced, with TVL, in a category the house rule ranks. */
export function comparablesOf(snapshot: { protocols: SnapshotProtocol[]; as_of: string }): Comparable[] {
  return snapshot.protocols
    .filter(
      (p) =>
        (p.mcap_usd ?? 0) > 0 &&
        p.tvl_usd > 0 &&
        (p.category === null || !EXCLUDED_CATEGORY.has(p.category)),
    )
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      age_days: ageDays(snapshot.as_of, p.listed_at),
      change_7d: p.change_7d ?? 0,
    }))
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Whether a protocol records a token at all, in any of the three token fields. */
function recordsToken(p: SnapshotProtocol): boolean {
  return p.symbol !== null || p.gecko_id !== null || p.mcap_usd !== null;
}

/** Token odds per age band, plus the overall share for unknown ages. */
function oddsBands(snapshot: { protocols: SnapshotProtocol[]; as_of: string }): { bands: OddsBand[]; overall: number } {
  let listed = 0;
  let listedToken = 0;
  const bands = BANDS.map((b) => ({
    label: b.label,
    from_days: b.from,
    to_days: b.to,
    protocols: 0,
    with_token: 0,
    odds: 0,
  }));
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age === null) continue;
    listed++;
    const has = recordsToken(p);
    if (has) listedToken++;
    const at = bands.findIndex((b) => age >= b.from_days && (b.to_days === null || age < b.to_days));
    if (at >= 0) {
      bands[at]!.protocols++;
      if (has) bands[at]!.with_token++;
    }
  }
  for (const b of bands) b.odds = b.protocols > 0 ? b.with_token / b.protocols : 0;
  return { bands, overall: listed > 0 ? listedToken / listed : 0 };
}

/** One logistic regression p(y=1) = sigmoid(b0 + b1*x), fitted by Newton steps (IRLS). */
function logitFit(xs: number[], ys: number[]): { b0: number; b1: number } {
  const n = xs.length;
  let pos = 0;
  for (const y of ys) pos += y;
  let b0 = Math.log((pos + 0.5) / (n - pos + 0.5));
  let b1 = 0;
  for (let it = 0; it < 30; it++) {
    let g0 = 1e-6 * b0;
    let g1 = 1e-6 * b1;
    let h00 = 1e-6;
    let h01 = 0;
    let h11 = 1e-6;
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-(b0 + b1 * xs[i]!)));
      const w = Math.max(p * (1 - p), 1e-9);
      const r = ys[i]! - p;
      g0 += r;
      g1 += r * xs[i]!;
      h00 += w;
      h01 += w * xs[i]!;
      h11 += w * xs[i]! * xs[i]!;
    }
    const det = h00 * h11 - h01 * h01;
    if (Math.abs(det) < 1e-12) break;
    const db0 = (h11 * g0 - h01 * g1) / det;
    const db1 = (h00 * g1 - h01 * g0) / det;
    b0 += db0;
    b1 += db1;
    if (Math.abs(db0) < 1e-10 && Math.abs(db1) < 1e-10) break;
  }
  return { b0, b1 };
}

/** Tie-aware rank area under the ROC curve of `scores` against 0/1 labels. */
function rankAuc(scores: number[], ys: number[]): number {
  const n = scores.length;
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s);
  let rankSumPos = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && order[j + 1]!.s === order[i]!.s) j++;
    const avgRank = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) if (ys[order[k]!.i]! === 1) rankSumPos += avgRank;
    i = j + 1;
  }
  const nPos = ys.reduce((a, b) => a + b, 0);
  const nNeg = n - nPos;
  return nPos > 0 && nNeg > 0 ? (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg) : 0.5;
}

/**
 * The odds evidence: the band table, and a leave-one-out test between two age-odds models over
 * the listed peers — the coarse bands, and a logistic on log10(age). Every held-out prediction
 * comes from the other peers only. The logistic is kept only if its mean squared error is
 * lower; the calibration block reports the kept model's held-out AUC and Brier, with the base
 * rate as the number to read them against. Deterministic arithmetic on the snapshot.
 */
function oddsEvidence(snapshot: { protocols: SnapshotProtocol[]; as_of: string }): {
  bands: OddsBand[];
  overall: number;
  odds: OddsModel;
  calibration: OddsCalibration;
} {
  const { bands, overall } = oddsBands(snapshot);
  const xs: number[] = [];
  const ys: number[] = [];
  const bandOf: number[] = [];
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age === null) continue;
    xs.push(Math.log10(Math.max(age, ODDS_FLOOR_DAYS)));
    ys.push(recordsToken(p) ? 1 : 0);
    bandOf.push(BANDS.findIndex((b) => age >= b.from && (b.to === null || age < b.to)));
  }
  const n = xs.length;
  const positives = ys.reduce((a, b) => a + b, 0);
  if (n < 8) {
    return {
      bands,
      overall,
      odds: { kind: 'bands', b0: 0, b1: 0, floor_days: ODDS_FLOOR_DAYS },
      calibration: { peers: n, positives, auc: 0.5, brier: 0, base_brier: overall * (1 - overall) },
    };
  }

  const predBand: number[] = [];
  const predLog: number[] = [];
  for (let i = 0; i < n; i++) {
    let bn = 0;
    let bp = 0;
    for (let j = 0; j < n; j++) {
      if (j !== i && bandOf[j] === bandOf[i]) {
        bn++;
        bp += ys[j]!;
      }
    }
    predBand.push(bn - 1 > 0 ? (bp - ys[i]!) / (bn - 1) : (positives - ys[i]!) / (n - 1));
    const keepX: number[] = [];
    const keepY: number[] = [];
    for (let j = 0; j < n; j++) {
      if (j !== i) {
        keepX.push(xs[j]!);
        keepY.push(ys[j]!);
      }
    }
    const fit = logitFit(keepX, keepY);
    predLog.push(1 / (1 + Math.exp(-(fit.b0 + fit.b1 * xs[i]!))));
  }
  const brierBand = mean(predBand.map((p, i) => (p - ys[i]!) ** 2));
  const brierLog = mean(predLog.map((p, i) => (p - ys[i]!) ** 2));
  const keepLog = brierLog < brierBand;
  const full = logitFit(xs, ys);
  return {
    bands,
    overall,
    odds: keepLog
      ? { kind: 'age-logistic', b0: full.b0, b1: full.b1, floor_days: ODDS_FLOOR_DAYS }
      : { kind: 'bands', b0: 0, b1: 0, floor_days: ODDS_FLOOR_DAYS },
    calibration: {
      peers: n,
      positives,
      auc: rankAuc(keepLog ? predLog : predBand, ys),
      brier: keepLog ? brierLog : brierBand,
      base_brier: overall * (1 - overall),
    },
  };
}

/**
 * Estimate the model on the snapshot. The curve is kept only if it beats the fixed multiple;
 * each correction only if the holdout error improves over the model without it.
 */
export function fitModel(snapshot: { protocols: SnapshotProtocol[]; as_of: string }): FittedModel {
  const rows = comparablesOf(snapshot);
  const odds = oddsEvidence(snapshot);

  const multiple = rows.length > 0 ? median(rows.map((r) => r.mcap_usd / r.tvl_usd)) : 1;
  const baselineError =
    rows.length > 0
      ? median(rows.map((r) => Math.max((multiple * r.tvl_usd) / r.mcap_usd, r.mcap_usd / (multiple * r.tvl_usd))))
      : Infinity;

  const ageVarOf = (c: Comparable): number => ageVar(c.age_days);
  const growthVarOf = (c: Comparable): number => growthVar(c.change_7d);

  const curveError = rows.length > 2 ? holdoutError(rows, []) : Infinity;
  const curveKept = curveError < baselineError;

  const ageError = rows.length > 3 ? holdoutError(rows, [ageVarOf]) : Infinity;
  const ageKept = curveKept && ageError < curveError;

  const afterAge = ageKept ? [ageVarOf] : [];
  const growthError =
    rows.length > 3 ? holdoutError(rows, [...afterAge, growthVarOf]) : Infinity;
  const baseError = ageKept ? ageError : curveError;
  const growthKept = curveKept && growthError < baseError;

  const line = fitLine(rows);
  const vars = ageKept || growthKept ? (ageKept ? [ageVarOf, growthVarOf] : [growthVarOf]) : [];
  const slopes = fitCorrections(rows, line, vars);
  const ageSlope = ageKept ? slopes[0]! : 0;
  const growthSlope = growthKept ? (ageKept ? slopes[1]! : slopes[0]!) : 0;

  const resid = holdoutLogResiduals(rows, vars);
  const value_range: ValueRange = {
    q10: quantile(resid, 0.1),
    q25: quantile(resid, 0.25),
    q75: quantile(resid, 0.75),
    q90: quantile(resid, 0.9),
  };
  const range_honesty = rows.length >= 8 ? rangeHonesty(rows, vars) : null;

  return {
    comparable_count: rows.length,
    intercept: line.intercept,
    slope: line.slope,
    age_slope: ageSlope,
    growth_slope: growthSlope,
    multiple,
    terms: [
      { name: 'fixed multiple: median mcap/tvl of the comparables', heldout_error: baselineError, kept: false },
      { name: 'size curve: log10(mcap) = a + b*log10(tvl), least squares', heldout_error: curveError, kept: curveKept },
      { name: 'age correction on the curve residual', heldout_error: ageError, kept: ageKept },
      { name: '7-day growth correction on the residual', heldout_error: growthError, kept: growthKept },
    ],
    bands: odds.bands,
    odds: odds.odds,
    calibration: odds.calibration,
    value_range,
    range_honesty,
    odds_unknown_age: odds.overall,
    unknown_age_days: UNKNOWN_AGE_DAYS,
    age_range_days: AGE_RANGE_DAYS,
    growth_scale: GROWTH_SCALE,
    growth_floor: GROWTH_FLOOR,
    growth_cap: GROWTH_CAP,
  };
}

/** The launch value of one protocol under `fit`, times its band's token odds. */
export function impliedFor(p: ScoringInput, asOf: string, fit: FittedModel): ImpliedBreakdown {
  const age = ageDays(asOf, p.listed_at);
  const av = ageVar(age);
  const gv = growthVar(p.change_7d);
  const curveValue =
    fit.comparable_count > 2
      ? 10 ** (fit.intercept + fit.slope * Math.log10(Math.max(p.tvl_usd, 1)) + fit.age_slope * av + fit.growth_slope * gv)
      : fit.multiple * Math.max(p.tvl_usd, 1);

  const band =
    age === null
      ? null
      : fit.bands.find((b) => age >= b.from_days && (b.to_days === null || age < b.to_days)) ?? null;
  const odds =
    fit.odds.kind === 'age-logistic' && age !== null
      ? 1 / (1 + Math.exp(-(fit.odds.b0 + fit.odds.b1 * Math.log10(Math.max(age, fit.odds.floor_days)))))
      : band === null
        ? fit.odds_unknown_age
        : band.odds;
  const implied = Math.max(1, Math.round(curveValue * odds));
  return {
    age,
    age_var: av,
    growth_var: gv,
    curve_value: curveValue,
    band_label: band === null ? 'age unknown' : band.label,
    odds,
    implied,
    range_low: Math.max(1, Math.round(implied * 10 ** fit.value_range.q25)),
    range_high: Math.max(1, Math.round(implied * 10 ** fit.value_range.q75)),
  };
}