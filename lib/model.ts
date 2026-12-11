// Unissued: one snapshot in, one ranked board out.
//
// The board is every protocol that passes the house watchlist rule, including those under the
// $50M floor. The value model is estimated on the snapshot itself, in lib/fit.ts, and no
// protocol name appears anywhere: a least-squares size curve over the priced comparables, an
// age correction and a 7-day growth correction kept only when a leave-one-out holdout improves,
// and token odds by age band. A pre-token protocol's implied value is its launch value times
// the odds of its age band:
//
//   implied = round(10^(a + b*log10(tvl) + ageSlope*ageVar + growthSlope*growthVar) * odds)
//
// Protocols whose token already trades are not ranked. They are listed apart.

import { fitModel, impliedFor } from './fit.ts';
import type { FittedModel } from './fit.ts';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's version label. The dashboard names it. */
export const MODEL_VERSION = 'unissued-3';

/** How many live-token protocols the "already trading" list carries, by market cap. */
export const LIVE_ROWS = 24;

/** Categories the house watchlist rule drops. Applied under the floor as well. */
export const EXCLUDED_CATEGORY = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** A name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Wrapped or staked products, as whole words. */
const WRAPPED = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange. */
const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** A farm step before it is joined into the one string the gate stores. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  on_watchlist: boolean;
  tvl_rank: number;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    age_days: number | null;
    growth_pct: number;
    curve_value_usd: number;
    token_odds: number;
    band_label: string;
  };
  farm_steps: string[];
}

/** The dashboard's view of one ranked row, including the farm plan the board stores. */
export interface RadarRow {
  rank: number;
  tvl_rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  growth_pct: number;
  curve_value_usd: number;
  token_odds: number;
  band_label: string;
  farm_steps: string[];
}

/** Where every protocol of the snapshot ended up: the cover's accounting line. */
export interface Accounting {
  total: number;
  ranked: number;
  token_recorded: number;
  excluded_category: number;
  excluded_product: number;
}

/** A live-token protocol. It already trades, so it is not on the ranked board. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  fit: FittedModel;
  accounting: Accounting;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** Whole days from `listedAt` to `asOf`, or null when either date is missing or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is the same kind of subject as the watchlist: no token on record, and not a
 * wrapped, staked, bridged, versioned, or exchange product. The category list is the house rule.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORY.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED.test(p.name) || EXCHANGE.test(p.name)) return false;
  return true;
}

/** A step as one string, inside the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and re-read this row.`;
  return s;
}

/** Dollars, with cents only under $1. */
function money(n: number): string {
  if (n < 1) return `$${n.toFixed(2)}`;
  return `$${Math.round(n)}`;
}

/** What one transaction costs on the protocol's first chain. */
function gasFor(chain: string): { setup: number; week: number; unit: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { setup: 14, week: 3.5, unit: 'Ethereum gas' };
  if (c === 'bitcoin') return { setup: 6, week: 2, unit: 'Bitcoin fees' };
  if (c === 'solana') return { setup: 0.2, week: 0.05, unit: 'Solana fees' };
  if (c === 'tron') return { setup: 1.5, week: 0.4, unit: 'TRON energy' };
  if (c.includes('l2') || c === 'base' || c === 'arbitrum' || c === 'optimism' || c === 'scroll' || c === 'linea' || c === 'blast' || c === 'mantle' || c === 'zksync era' || c === 'polygon') {
    return { setup: 0.35, week: 0.1, unit: 'L2 gas' };
  }
  return { setup: 0.8, week: 0.25, unit: 'network fees' };
}

/** Position size, from TVL alone. A larger pool gets a larger test, still a small ticket. */
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 400;
  if (tvl >= 250_000_000) return 200;
  if (tvl >= 50_000_000) return 100;
  if (tvl >= 15_000_000) return 50;
  return 25;
}

/** How long to leave it. Newer protocols need a longer window before a second snapshot. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 21;
  if (age < 90) return 45;
  if (age < 365) return 30;
  return 14;
}

/** The position to open, and the action to repeat, from the category only. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): { open: string; weekly: string } {
  const c = (p.category ?? '').toLowerCase();
  const ticket = money(capital);
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return {
      open: `Supply ${ticket} of USDC to ${name} on ${chain}.`,
      weekly: `Borrow about a fifth of that deposit once, then repay it, so the account is not only a supply.`,
    };
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged')) {
    return {
      open: `Add ${ticket} of liquidity to the deepest pool ${name} lists on ${chain}.`,
      weekly: `Swap once in that pool for a few dollars, so the liquidity is not a silent deposit.`,
    };
  }
  if (c.includes('prediction')) {
    return {
      open: `Fund ${name} with ${ticket} on ${chain} and buy one outcome.`,
      weekly: `Settle that outcome or buy one more. Do not add a second market on day one.`,
    };
  }
  if (c.includes('rwa')) {
    return {
      open: `Mint ${ticket} of the yield asset ${name} offers on ${chain} and keep the receipt in the farm wallet.`,
      weekly: `Check the receipt balance against the amount you minted. Do not bridge the receipt out.`,
    };
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return {
      open: `Deposit ${ticket} of USDC as margin on ${name} and open one hedge smaller than the margin.`,
      weekly: `Close that hedge or roll it once. Leave the rest of the margin untouched.`,
    };
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) {
    return {
      open: `Deposit ${ticket} into the largest vault ${name} runs on ${chain} and keep the share token.`,
      weekly: `Confirm the shares are still in the farm wallet. Do not move them into another protocol.`,
    };
  }
  if (c.includes('insurance')) {
    return {
      open: `Buy ${ticket} of cover from ${name} on ${chain}.`,
      weekly: `Confirm the cover has not expired. Renew only inside ${name}'s own app.`,
    };
  }
  return {
    open: `Deposit ${ticket} into ${name} on ${chain} and keep the receipt in the farm wallet.`,
    weekly: `Do one in-app action: a vote, a claim of zero, or a second deposit of a few dollars.`,
  };
}

/** Six steps. Cost and time change with the chain, the TVL, the age, and the category. */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const { open, weekly } = actionsFor(p, capital, chain);
  return [
    {
      text: `Create a fresh wallet on ${chain} and send only the farm size to it. Keep the seed phrase offline.`,
      cost: `${money(gas.setup)} of ${gas.unit} to fund the wallet`,
      time: '10 minutes',
    },
    {
      text: open,
      cost: `${money(capital)} of capital and about ${money(gas.setup)} of ${gas.unit}`,
      time: '20 minutes',
    },
    {
      text: weekly,
      cost: `about ${money(gas.week)} of ${gas.unit} for that action`,
      time: `10 minutes, once during the ${hold}-day hold`,
    },
    {
      text: `Leave the position open for ${hold} days. Closing it the same day never shows up on a later read of this board.`,
      cost: `${money(capital)} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Read rewards only inside ${p.name}'s own app. If a page asks for a fee or for the seed phrase, stop and do not sign.`,
      cost: 'nothing to read the page',
      time: '10 minutes, on the day you exit',
    },
    {
      text: `Withdraw back to the farm wallet and write three dates in a log: opened, the weekly action, and closed.`,
      cost: `about ${money(gas.setup)} of ${gas.unit} to unwind`,
      time: '15 minutes',
    },
  ];
}

/** The live-token protocols, by market cap. They are not scored. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** The protocols the board ranks, strongest first, ranks 1..n. */
export function buildBoard(snapshot: Snapshot, fit: FittedModel = fitModel(snapshot)): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const watch = new Set(snapshot.watchlist);
  const scored = [...chosen.values()].map((p) => {
    const b = impliedFor(p, snapshot.as_of, fit);
    return { p, b, onWatch: watch.has(p.slug) };
  });

  const byTvl = [...scored].sort(
    (a, b) => b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
  );
  const tvlRank = new Map(byTvl.map((s, i) => [s.p.slug, i + 1]));

  scored.sort((a, b) => b.b.implied - a.b.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    on_watchlist: s.onWatch,
    tvl_rank: tvlRank.get(s.p.slug) ?? i + 1,
    age_days: s.b.age,
    implied_value_usd: s.b.implied,
    model: {
      age_days: s.b.age,
      growth_pct: round4(s.p.change_7d ?? 0),
      curve_value_usd: Math.round(s.b.curve_value),
      token_odds: round4(s.b.odds),
      band_label: s.b.band_label,
    },
    farm_steps: farmSteps(s.p, s.b.age).map(stepText),
  }));
}

/** A board row as the dashboard receives it. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    tvl_rank: row.tvl_rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    on_watchlist: row.on_watchlist,
    implied_value_usd: row.implied_value_usd,
    growth_pct: row.model.growth_pct,
    curve_value_usd: row.model.curve_value_usd,
    token_odds: row.model.token_odds,
    band_label: row.model.band_label,
    farm_steps: row.farm_steps,
  };
}

/** Where every protocol of the snapshot ended up: ranked, already trading, or excluded, and why. */
function accountingOf(snapshot: Snapshot, board: BoardRow[]): Accounting {
  const ranked = new Set(board.map((r) => r.slug));
  let tokenRecorded = 0;
  let excludedCategory = 0;
  let excludedProduct = 0;
  for (const p of snapshot.protocols) {
    if (ranked.has(p.slug)) continue;
    if (!isPreToken(p)) tokenRecorded++;
    else if (p.category !== null && EXCLUDED_CATEGORY.has(p.category)) excludedCategory++;
    else excludedProduct++;
  }
  return {
    total: snapshot.protocols.length,
    ranked: board.length,
    token_recorded: tokenRecorded,
    excluded_category: excludedCategory,
    excluded_product: excludedProduct,
  };
}

/** The board and the payload the page reads. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitModel(snapshot);
  const board = buildBoard(snapshot, fit);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !r.on_watchlist).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    fit,
    accounting: accountingOf(snapshot, board),
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it has the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board fails the gate, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share one implied value`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const step of r.farm_steps) {
      if (step.length < 20 || step.length > 600) return `${r.slug} has a farm step of ${step.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** The dashboard's dataset as one script. No fetch. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
