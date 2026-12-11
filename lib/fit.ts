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
//   token odds   among protocols with a listed_at, the share that record a token, per age
//                band. A pre-token protocol's implied value is its launch value times the
//                odds of its band; an unknown age takes the overall share.
//
// Everything is ordinary arithmetic on the snapshot, so two runs write the same bytes.

import { EXCLUDED_CATEGORY, ageDays } from './model.ts';
import type { SnapshotProtocol } from './model.ts';

/** A term of the model, with its held-out median error and whether the data kept it. */
export interface FitTerm {
  name: string;
  heldout_error: number;
  walkforward_error: number;
  kept: boolean;
}

/** One decile of the listed peers: the odds the model printed vs the share that recorded a token. */
export interface OddsCalibrationRow {
  pred: number;
  realised: number;
  n: number;
}

/** Quality of the printed band odds over the listed peers. Evidence only: changes no prediction. */
export interface OddsQuality {
  brier: number;
  auc: number;
  base_rate: number;
  walkforward_brier: number;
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

/** The estimated model. The dashboard shows it; impliedFor() applies it. */
export interface FittedModel {
  comparable_count: number;
  intercept: number;
  slope: number;
  age_slope: number;
  growth_slope: number;
  multiple: number;
  terms: FitTerm[];
  calibration: OddsCalibrationRow[];
  odds_quality: OddsQuality;
  bands: OddsBand[];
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

/**
 * Walk-forward median error of the model [curve, vars...]: fit the line and the correction
 * slopes on the first half of the comparables (slug order), then score the second half the
 * same way the leave-one-out does. A term that survives both tests is kept by two windows.
 */
function walkForwardError(rows: Comparable[], vars: Array<(c: Comparable) => number>): number {
  const half = rows.length >> 1;
  const train = rows.slice(0, half);
  const test = rows.slice(half);
  if (train.length < 3 || test.length === 0) return Infinity;
  const line = fitLine(train);
  const slopes = fitCorrections(train, line, vars);
  const errs: number[] = [];
  for (const c of test) {
    let logPred = logCurve(line, c.tvl_usd);
    for (let k = 0; k < vars.length; k++) logPred += slopes[k]! * vars[k]!(c);
    const pred = 10 ** logPred;
    errs.push(Math.max(pred / c.mcap_usd, c.mcap_usd / pred));
  }
  return median(errs);
}

/** One listed peer with a known age: the odds its band prints, the band's index, and the token flag. */
interface OddsPeer {
  pred: number;
  at: number;
  slug: string;
  has: boolean;
}

/**
 * The listed peers with a known age and the odds their band prints, built once. The deciles and
 * the quality numbers below both read it, so they can never disagree about who is in the set.
 */
function oddsPeerRows(
  snapshot: { protocols: SnapshotProtocol[]; as_of: string },
  bands: OddsBand[],
  overall: number,
): OddsPeer[] {
  const rows: OddsPeer[] = [];
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age === null) continue;
    const at = bands.findIndex((b) => age >= b.from_days && (b.to_days === null || age < b.to_days));
    rows.push({ pred: at < 0 ? overall : bands[at]!.odds, at, slug: p.slug, has: recordsToken(p) });
  }
  return rows;
}

/**
 * Calibration of the printed band odds over the listed peers: sort them by the odds their band
 * prints, cut into ten equal-count deciles, and report each decile's predicted share against
 * the share that actually recorded a token. Evidence only — it changes no prediction.
 */
function oddsCalibration(
  snapshot: { protocols: SnapshotProtocol[]; as_of: string },
  bands: OddsBand[],
  overall: number,
): OddsCalibrationRow[] {
  const rows = oddsPeerRows(snapshot, bands, overall);
  rows.sort((a, b) => (a.pred - b.pred) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const out: OddsCalibrationRow[] = [];
  const per = Math.ceil(rows.length / 10);
  for (let start = 0; start < rows.length; start += per) {
    const group = rows.slice(start, start + per);
    if (group.length === 0) break;
    out.push({
      pred: mean(group.map((g) => g.pred)),
      realised: group.filter((g) => g.has).length / group.length,
      n: group.length,
    });
  }
  return out;
}

/**
 * Quality of the printed band odds over the same peers: the Brier score against the base-rate
 * baseline, the AUC of the printed odds over the token/no-token outcome with exact ties scored
 * a half, and a walk-forward Brier that fits the bands on the first half of the peers in slug
 * order and scores the second half on what those fitted bands say. Evidence only — it changes
 * no prediction.
 */
function oddsQuality(
  snapshot: { protocols: SnapshotProtocol[]; as_of: string },
  bands: OddsBand[],
  overall: number,
): OddsQuality {
  const rows = oddsPeerRows(snapshot, bands, overall);
  const n = rows.length;
  const pos = rows.filter((r) => r.has).length;
  const base = n > 0 ? pos / n : 0;
  const brier = n > 0 ? rows.reduce((s, r) => s + (r.pred - (r.has ? 1 : 0)) ** 2, 0) / n : 0;

  let auc = 0;
  if (pos > 0 && pos < n) {
    const sorted = [...rows].sort((a, b) => a.pred - b.pred);
    let negBelow = 0;
    let i = 0;
    while (i < sorted.length) {
      let j = i;
      while (j < sorted.length && sorted[j]!.pred === sorted[i]!.pred) j++;
      const posAt = sorted.slice(i, j).filter((r) => r.has).length;
      const negAt = j - i - posAt;
      auc += posAt * (negBelow + 0.5 * negAt);
      negBelow += negAt;
      i = j;
    }
    auc /= pos * (n - pos);
  }

  let walkforward = 0;
  const bySlug = [...rows].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const half = bySlug.length >> 1;
  const train = bySlug.slice(0, half);
  const test = bySlug.slice(half);
  if (train.length > 0 && test.length > 0) {
    const trainOverall = train.filter((r) => r.has).length / train.length;
    const fitted = bands.map((_b, k) => {
      const g = train.filter((r) => r.at === k);
      return g.length > 0 ? g.filter((r) => r.has).length / g.length : trainOverall;
    });
    walkforward =
      test.reduce((s, r) => s + ((r.at >= 0 ? fitted[r.at]! : trainOverall) - (r.has ? 1 : 0)) ** 2, 0) /
      test.length;
  }

  return { brier, auc, base_rate: base, walkforward_brier: walkforward };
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

/**
 * Estimate the model on the snapshot. The curve is kept only if it beats the fixed multiple;
 * each correction only if the holdout error improves over the model without it.
 */
export function fitModel(snapshot: { protocols: SnapshotProtocol[]; as_of: string }): FittedModel {
  const rows = comparablesOf(snapshot);
  const { bands, overall } = oddsBands(snapshot);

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

  const wfTest = rows.slice(rows.length >> 1);
  const wfMultiple =
    wfTest.length > 0
      ? median(wfTest.map((r) => Math.max((multiple * r.tvl_usd) / r.mcap_usd, r.mcap_usd / (multiple * r.tvl_usd))))
      : Infinity;
  const wfCurve = rows.length > 2 ? walkForwardError(rows, []) : Infinity;
  const wfAge = rows.length > 3 ? walkForwardError(rows, [ageVarOf]) : Infinity;
  const wfGrowth = rows.length > 3 ? walkForwardError(rows, [...afterAge, growthVarOf]) : Infinity;

  return {
    comparable_count: rows.length,
    intercept: line.intercept,
    slope: line.slope,
    age_slope: ageSlope,
    growth_slope: growthSlope,
    multiple,
    terms: [
      { name: 'fixed multiple: median mcap/tvl of the comparables', heldout_error: baselineError, walkforward_error: wfMultiple, kept: false },
      { name: 'size curve: log10(mcap) = a + b*log10(tvl), least squares', heldout_error: curveError, walkforward_error: wfCurve, kept: curveKept },
      { name: 'age correction on the curve residual', heldout_error: ageError, walkforward_error: wfAge, kept: ageKept },
      { name: '7-day growth correction on the residual', heldout_error: growthError, walkforward_error: wfGrowth, kept: growthKept },
    ],
    calibration: oddsCalibration(snapshot, bands, overall),
    odds_quality: oddsQuality(snapshot, bands, overall),
    bands,
    odds_unknown_age: overall,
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
  const odds = band === null ? fit.odds_unknown_age : band.odds;
  const implied = Math.max(1, Math.round(curveValue * odds));
  return {
    age,
    age_var: av,
    growth_var: gv,
    curve_value: curveValue,
    band_label: band === null ? 'age unknown' : band.label,
    odds,
    implied,
  };
}