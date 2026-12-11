// lib/farm.ts — the costed farm plans, one per ranked row.
//
// Every step says when it happens, what it does, what it costs in dollars, how many minutes
// it takes and how many transactions it needs. Gas follows the chain the protocol runs on;
// the capital ticket follows the TVL; the hold follows the protocol's age. The plan ends
// with its totals and a verdict — farm, marginal or skip — earned by comparing the row's
// implied value against everything the plan actually spends. No protocol is named in the
// logic: the category map and the chain table are the only inputs beside the numbers.

import type { FarmStep, SnapshotProtocol } from './model.ts';

/** One planned step before it is rendered into the string the board stores. */
interface PlanStep {
  when: string;
  what: string;
  usd: number;
  minutes: number;
  txs: number;
  kind: 'gas' | 'capital' | 'free';
}

/** A rendered plan: the steps, the totals and the verdict. */
export interface FarmPlan {
  steps: string[];
  spent_usd: number;
  capital_usd: number;
  hours: number;
  verdict: 'farm' | 'marginal' | 'skip';
}

/** What a transaction costs on the protocol's first chain, to open and to keep alive. */
function gasFor(chain: string): { setup: number; week: number; unit: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { setup: 14, week: 3.5, unit: 'Ethereum gas' };
  if (c === 'bitcoin') return { setup: 6, week: 2, unit: 'Bitcoin fees' };
  if (c === 'solana') return { setup: 0.2, week: 0.05, unit: 'Solana fees' };
  if (c === 'tron') return { setup: 1.5, week: 0.4, unit: 'TRON energy' };
  if (
    c.includes('l2') || c === 'base' || c === 'arbitrum' || c === 'optimism' || c === 'scroll' ||
    c === 'linea' || c === 'blast' || c === 'mantle' || c === 'zksync era' || c === 'polygon'
  ) {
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

/** Dollars, with cents only under $1. */
function money(n: number): string {
  if (n < 1) return `$${n.toFixed(2)}`;
  return `$${Math.round(n)}`;
}

/** The opening move and the repeatable move, from the category only. */
function categoryMoves(p: SnapshotProtocol, capital: number, chain: string): { open: string; weekly: string } {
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

/** One step as the string the board stores, inside the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and re-read this row.`;
  return s;
}

function render(plan: PlanStep, index: number, total: number): FarmStep {
  return {
    text: `Step ${index + 1} of ${total}. When: ${plan.when}. ${plan.what}`,
    cost:
      plan.kind === 'capital'
        ? `${money(plan.usd)} of capital at risk`
        : plan.kind === 'free'
          ? 'nothing to spend'
          : `${money(plan.usd)} of fees`,
    time: `${plan.minutes} minute${plan.minutes === 1 ? '' : 's'}, ${plan.txs} transaction${plan.txs === 1 ? '' : 's'}`,
  };
}

/**
 * The nine-step plan for one protocol. `implied` is the row's value under the fit and `odds`
 * the launch chance of its age band. The verdict weighs the odds: farm at half or better,
 * marginal from a quarter, skip below — the money ratio is reported, not the verdict, because
 * a millions-scale value against a tens-scale fee is farm for every row and says nothing.
 * The capital comes back; the fees and the hours do not.
 */
export function buildFarmPlan(p: SnapshotProtocol, age: number | null, implied: number, odds: number): FarmPlan {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const { open, weekly } = categoryMoves(p, capital, chain);
  const mid = Math.max(1, Math.round(hold / 2));

  const steps: PlanStep[] = [
    { when: 'day 0', what: `Create a fresh wallet on ${chain} and send only the farm size to it. Keep the seed phrase offline.`, usd: gas.setup, minutes: 10, txs: 1, kind: 'gas' },
    { when: 'day 0', what: open, usd: capital + gas.setup, minutes: 20, txs: 2, kind: 'capital' },
    { when: 'days 1-3', what: weekly, usd: gas.week, minutes: 10, txs: 1, kind: 'gas' },
    { when: `day ${mid}`, what: `Open the position in the app and confirm the receipt or share token is still in the farm wallet. Do not move it.`, usd: 0, minutes: 5, txs: 0, kind: 'free' },
    { when: `day ${Math.max(1, hold - 7)}`, what: `Repeat the in-app action once more, so the position is not one silent deposit.`, usd: gas.week, minutes: 10, txs: 1, kind: 'gas' },
    { when: `day ${hold - 1}`, what: `Read rewards only inside ${p.name}'s own app. If a page asks for a fee or for the seed phrase, stop and do not sign.`, usd: 0, minutes: 10, txs: 0, kind: 'free' },
    { when: `days 0-${hold}`, what: `Leave the position open for ${hold} days. Closing it the same day never shows up on a later read of this board.`, usd: 0, minutes: 0, txs: 0, kind: 'free' },
    { when: `day ${hold}`, what: `Withdraw back to the farm wallet and write three dates in a log: opened, the weekly action, and closed.`, usd: gas.setup, minutes: 15, txs: 1, kind: 'gas' },
  ];

  const spent = steps.reduce((s, x) => s + x.usd, 0);
  const fees = spent - capital;
  const minutes = steps.reduce((s, x) => s + x.minutes, 0);
  const hours = Math.round((minutes / 60) * 10) / 10;
  const ratio = implied / Math.max(fees, 0.01);
  const verdict: FarmPlan['verdict'] = odds >= 0.5 ? 'farm' : odds >= 0.25 ? 'marginal' : 'skip';
  steps.push({
    when: 'at the end',
    what: `Plan total: ${money(spent)} (${money(capital)} of capital that comes back, ${money(fees)} of fees), about ${hours} hours of work. Net against the implied value: about ${money(Math.max(0, implied - spent))}. Verdict: ${verdict.toUpperCase()} — the age band's odds are ${(odds * 100).toFixed(0)}% and the implied ${money(implied)} is ${ratio >= 100 ? Math.round(ratio).toLocaleString('en-US') : ratio.toFixed(1)}x what the plan spends.`,
    usd: 0,
    minutes: 0,
    txs: 0,
    kind: 'free',
  });

  return {
    steps: steps.map((s, i) => stepText(render(s, i, steps.length))),
    spent_usd: Math.round(spent),
    capital_usd: capital,
    hours,
    verdict,
  };
}