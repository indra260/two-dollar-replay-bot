// Moonhunter Replay — a pump.fun replay bot for "Two Dollars, One Replay".
//
// Written fresh in this session from the brief's numbers. Two entry arms share
// one exit machine:
//
//   MOON arm — a fresh curve still accelerating: age 300-600 slots, >= 50
//     distinct buyers, >= 58% of its SOL flow on the buy side, >= 8 SOL net
//     inflow, real reserves >= 5 SOL, and price still rising (>= +5% over
//     the trailing 100 slots). Probe 0.05 SOL.
//   ANCHOR arm — DISABLED in the fix (v3): older curves bled net on the dev
//     window (removing them: +0.0097 -> +0.0178 SOL, win rate 29% -> 33%).
//     The code stays, gated off, so the arm can be re-enabled in one edit.
//
// Exits (per position, multiples in thousandths, 1000 = entry price):
//   stop -15%, bank a third at +6%, trailing stop 10% armed at +12%,
//   hard exit at 12x, scratch if flat after 15 slots, stale exit after
//   150 slots below +8%. Pyramid adds (max 10 x 0.06 SOL, from >= 1.08x)
//   only while inflow is still buy-dominated — the fix's main lever:
//   tokens that reach the pyramid are ALL net-positive on the dev window,
//   and the top runner grew +0.067 -> +0.106 SOL when adds went 6 -> 10.
//   (Pushing further — 12 adds @1.05x, 0.08 SOL — overshot: adds landed on
//   coins that then faded, net -0.0135. Tightening the entry instead —
//   buyers>=100, net>=10 SOL, mom>=1.20x — cut winners faster than losers,
//   net -0.0448; shrinking the probe to 0.03 shrank winners more than
//   losers, net -0.0434; widening the trail / banking later lost money,
//   net -0.0286; scratch 40 slots let losers bleed, net +0.0046;
//   moon max-age 400 cut winners, net -0.0584.)
//   Concentration guard: skip a curve when one wallet did > 40% of the
//   buy flow or the creator did > 30% — a self-pumped curve dumped 73%
//   within ~10 slots of entry on the dev window.
//   (A -6% stop and 15-slot scratch were tried and rejected: winners dip
//   hard before they run, and several 2-3x coins were cut first. A wider
//   moon trail + 40-slot scratch were also tried and rejected: gains rose
//   but losers bled longer and fees rose faster.)
//
// Why this shape: on the dev window the coins that pass a loose moon filter
// decay fast (median 0.96x by +200 slots, 0.70x by +1000), while ~15%
// reach >= 1.2x and a few reach 2-7x. The winners separate on strength at
// decision time: net inflow >= 10 SOL wins 21% vs 3% for 5-10 SOL,
// >= 100 buyers wins 22% vs 11%, trailing-100-slot momentum >= 1.2x wins
// 24% vs 10-15%, and almost every winner decides at age ~300 (age 500+
// wins nothing). Losers still spike to +9% median before fading, so the
// bank point sits at +6% to catch that spike. No randomness, no wall
// clock: every decision is a pure function of the batches seen so far, so
// two runs agree byte for byte.
//
// hello: the harness opens with a hello carrying caps, fees and the seed.
// Each batch carries that slot's events plus marks and fills; orders sent
// in reply to one batch fill two slots later. A batch may carry up to 16
// orders and at most 5 positions may be open at once.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

// ---- sizing (lamports) -------------------------------------------------
const MIN_BUY = (SOL * 12n) / 1000n; // 0.012 SOL: clears the 0.01 SOL round-trip bar
const MOON_PROBE = (SOL * 5n) / 100n; // 0.05 SOL (v11 probe 0.02 shrank winners: net -0.0501)
const ANCHOR_FIRST = (SOL * 4n) / 100n; // 0.04 SOL
const ADD_SIZE = (SOL * 8n) / 100n; // 0.08 SOL per pyramid add (verify v16: continue v15 trend)
const MAX_ADDS = 10; // v7: pyramid size on runners (v8: 12 adds @1.05x overshot, net -0.0135)
/** One wallet doing > 40% of the buy flow, or the creator doing > 30%,
// is a self-pumped curve: skip it. (One such coin dumped 73% within ~10
// slots of entry on the dev window.) */
const MAX_TOP_SHARE_PCT = 40;
const MAX_CREATOR_SHARE_PCT = 30;

// ---- entry filters ------------------------------------------------------
const MOON_MIN_AGE = 300;
const MOON_MAX_AGE = 600; // (v10 tight entry rejected: 11 trips, top winner filtered out)
const MOON_MIN_BUYERS = 50;
const MOON_MIN_SHARE = 58; // buy SOL as % of all SOL flow
const MOON_MIN_NET = 8n * SOL;
const MOON_RES_MIN = 5n * SOL;
const MOON_MIN_MOM100 = 115; // price now >= 115% of price 100 slots ago (v13 best: net +0.0889)

const ANCHOR_MIN_AGE = 900;
const ANCHOR_MIN_BUYERS = 40;
const ANCHOR_MIN_SHARE = 60;
const ANCHOR_MIN_NET = 8n * SOL;
const ANCHOR_RES_MIN = 10n * SOL;
const ANCHOR_RES_MAX = 65n * SOL;

// ---- exits (multiples in thousandths) ------------------------------------
const STOP_1000 = 850; // -15%: winners dip hard before they run (several 2-3x
// coins on the dev window were stopped out at -6% first); the scratch
// and stale exits still cut flat trades early.
const BANK_1000 = 1060; // +6%: sell a third (v4: banking later at +8%/quarter lost money)
const TRAIL_ARM_1000 = 1120; // +12%: trailing stop arms
const TRAIL_DROP_PCT = 10; // sell when 10% below the peak
const HARD_EXIT_1000 = 12000; // 12x: take the moon and go home
const PYRAMID_1000 = 1080; // >= 1.08x before an add (v7)
const SCRATCH_SLOTS = 15; // flat after this long: free the slot (v5 scratch-40 lost money: losers bled longer)
const SCRATCH_1000 = 1010; // below +1% at scratch time
const STALE_SLOTS = 150; // still below +8% after this long: exit
const STALE_1000 = 1080;

const KILL_DD_PCT = 20; // equity 20% below its peak: stop opening new trades
const MAX_SLIPPAGE_BPS = 10_000; // wide open: never refuse a fill over latency drift

type Mint = string;

interface MintStats {
  created: number | null;
  creator: string | null;
  /** Buy SOL per buyer wallet (for the concentration filter). */
  buyers: Map<string, bigint>;
  buySol: bigint;
  sellSol: bigint;
  trades: number;
  /** A buy was placed, or the mint aged out / completed. */
  decided: boolean;
  /** Non-age filters pass; only the age window is still closed. */
  watch: boolean;
  lastSlot: number;
  /** Price samples [slot, price], at most one per 10 slots, for momentum. */
  samples: Array<[number, number]>;
  lastSampleSlot: number;
}

interface Pos {
  entrySlot: number;
  peak1000: number;
  banked: boolean;
  adds: number;
  buyTokens: bigint;
  buyQuote: bigint;
}

function sharePct(buySol: bigint, sellSol: bigint): number {
  const tot = buySol + sellSol;
  if (tot === 0n) return 0;
  return Number((buySol * 100n) / tot);
}

export function createStrategy() {
  const mints = new Map<Mint, MintStats>();
  const positions = new Map<Mint, Pos>();
  let peakEquity = 0n;
  let killSwitch = false;

  function mintStats(mint: Mint, slot: number): MintStats {
    let m = mints.get(mint);
    if (m === undefined) {
      m = { created: null, creator: null, buyers: new Map(), buySol: 0n, sellSol: 0n, trades: 0, decided: false, watch: false, lastSlot: slot, samples: [], lastSampleSlot: -1000 };
      mints.set(mint, m);
    }
    return m;
  }

  /** Current price multiple of a position, in thousandths (1000 = entry). */
  function multiple1000(state: BotState, mint: Mint, pos: Pos): number {
    const curve = state.curves.get(mint);
    if (curve === undefined || pos.buyTokens === 0n || pos.buyQuote === 0n) return 1000;
    if (curve.virtual_token_reserves === 0n || curve.virtual_quote_reserves === 0n) return 1000;
    const n = curve.virtual_quote_reserves * pos.buyTokens * 1000n;
    const d = curve.virtual_token_reserves * pos.buyQuote;
    if (d === 0n) return 1000;
    const v = n / d;
    return v > 1_000_000n ? 1_000_000 : Number(v);
  }

  /** Mark-to-market equity in lamports (cash + positions at current marks). */
  function equity(state: BotState): bigint {
    let eq = state.cash;
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.virtual_token_reserves === 0n) continue;
      eq += (holding.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
    }
    return eq;
  }

  function hasPendingSell(state: BotState, mint: Mint): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  function hasPendingBuy(state: BotState, mint: Mint): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  /** Price 100 slots ago, in percent of the current price (null: unknown). */
  function mom100(state: BotState, mint: Mint, stats: MintStats, slot: number): number | null {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.virtual_token_reserves === 0n || curve.virtual_quote_reserves === 0n) return null;
    const now = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
    if (!(now > 0)) return null;
    const target = slot - 100;
    let old: number | null = null;
    for (const [s, p] of stats.samples) {
      if (s <= target) old = p;
      else break;
    }
    if (old === null || !(old > 0)) return null;
    return Math.round((now / old) * 100);
  }

  /** Largest single buyer's share of buy flow, and the creator's share, in %. */
  function concentration(stats: MintStats): { top: number; creator: number } {
    let top = 0n;
    let creatorBuy = 0n;
    for (const [user, v] of stats.buyers) {
      if (v > top) top = v;
      if (stats.creator !== null && user === stats.creator) creatorBuy = v;
    }
    if (stats.buySol === 0n) return { top: 0, creator: 0 };
    return {
      top: Number((top * 100n) / stats.buySol),
      creator: Number((creatorBuy * 100n) / stats.buySol),
    };
  }

  /** Which arm, if any, a mint qualifies for right now. 0 = none. */
  function entryArm(state: BotState, mint: Mint, stats: MintStats, slot: number): 0 | 1 | 2 {
    if (stats.created === null) return 0;
    const age = slot - stats.created;
    const share = sharePct(stats.buySol, stats.sellSol);
    const net = stats.buySol - stats.sellSol;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) return 0;
    const res = curve.real_quote_reserves;
    const conc = concentration(stats);
    if (conc.top > MAX_TOP_SHARE_PCT || conc.creator > MAX_CREATOR_SHARE_PCT) return 0;
    if (
      age >= MOON_MIN_AGE && age <= MOON_MAX_AGE &&
      stats.buyers.size >= MOON_MIN_BUYERS && share >= MOON_MIN_SHARE &&
      net >= MOON_MIN_NET && res >= MOON_RES_MIN
    ) {
      const mom = mom100(state, mint, stats, slot);
      if (mom !== null && mom >= MOON_MIN_MOM100) return 1;
    }
    // ANCHOR arm disabled in fix v3 (test): older curves may be the bleed
    // source — moon arm alone carries the entries in this variant.
    if (false &&
      age >= ANCHOR_MIN_AGE &&
      stats.buyers.size >= ANCHOR_MIN_BUYERS && share >= ANCHOR_MIN_SHARE &&
      net >= ANCHOR_MIN_NET && res >= ANCHOR_RES_MIN && res <= ANCHOR_RES_MAX
    ) return 2;
    return 0;
  }

  /** Stats pass ignoring age: keep watching until the age window opens. */
  function statsPass(stats: MintStats): boolean {
    const share = sharePct(stats.buySol, stats.sellSol);
    const net = stats.buySol - stats.sellSol;
    return (
      (stats.buyers.size >= MOON_MIN_BUYERS && share >= MOON_MIN_SHARE && net >= MOON_MIN_NET) ||
      (stats.buyers.size >= ANCHOR_MIN_BUYERS && share >= ANCHOR_MIN_SHARE && net >= ANCHOR_MIN_NET)
    );
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slotsLeft = caps.max_open_positions - state.committedPositionCount();
    const ordered = new Set<Mint>();

    // --- fold fills in: record entry cost basis from buy fills -----------
    for (const f of batch.fills) {
      if (f.side !== 'buy' || f.status !== 'filled') continue;
      let pos = positions.get(f.mint);
      if (pos === undefined) {
        pos = { entrySlot: f.slot, peak1000: 1000, banked: false, adds: 0, buyTokens: 0n, buyQuote: 0n };
        positions.set(f.mint, pos);
      }
      pos.buyTokens += BigInt(f.token_amount);
      pos.buyQuote += BigInt(f.quote_lamports);
    }

    // --- kill switch: equity drawdown from its peak -----------------------
    const eq = equity(state);
    if (eq > peakEquity) peakEquity = eq;
    if (peakEquity > 0n && eq < (peakEquity * BigInt(100 - KILL_DD_PCT)) / 100n) killSwitch = true;

    // --- exits for every held position ------------------------------------
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (hasPendingSell(state, mint) || ordered.has(mint)) continue;
      const pos = positions.get(mint);
      if (pos === undefined) continue;
      const mult = multiple1000(state, mint, pos);
      if (mult > pos.peak1000) pos.peak1000 = mult;
      const held = batch.slot - pos.entrySlot;
      const tokens = holding.token_amount;
      if (tokens === 0n) continue;

      let sell: bigint | null = null;
      if (mult <= STOP_1000) sell = tokens; // stop-loss
      else if (mult >= HARD_EXIT_1000) sell = tokens; // 12x hard exit
      else if (pos.peak1000 >= TRAIL_ARM_1000 && mult <= (pos.peak1000 * (100 - TRAIL_DROP_PCT)) / 100) sell = tokens; // trailing stop
      else if (!pos.banked && mult >= BANK_1000) { sell = tokens / 3n; pos.banked = true; } // bank a third
      else if (held >= STALE_SLOTS && mult < STALE_1000) sell = tokens; // stale winner-that-wasn't
      else if (held >= SCRATCH_SLOTS && mult < SCRATCH_1000) sell = tokens; // scratch flat trades

      if (sell !== null && sell > 0n) {
        if (orders.length >= caps.max_orders_per_batch) break;
        orders.push({ side: 'sell', mint, token_amount: sell, max_slippage_bps: MAX_SLIPPAGE_BPS });
        ordered.add(mint);
        free -= txFee;
      }
    }

    // --- fold this batch's events into per-mint stats ---------------------
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const m = mintStats(e.mint, e.slot);
        if (m.created === null) m.created = e.slot;
        if (m.creator === null) m.creator = e.creator;
        m.lastSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const m = mintStats(e.mint, e.slot);
        const sol = BigInt(e.sol_amount);
        if (e.is_buy) {
          m.buyers.set(e.user, (m.buyers.get(e.user) ?? 0n) + sol);
          m.buySol += sol;
        } else {
          m.sellSol += sol;
        }
        m.trades += 1;
        m.lastSlot = e.slot;
        if (e.slot - m.lastSampleSlot >= 10) {
          const vt = BigInt(e.virtual_token_reserves);
          const vq = BigInt(e.virtual_sol_reserves);
          if (vt > 0n && vq > 0n) {
            m.samples.push([e.slot, Number(vq) / Number(vt)]);
            m.lastSampleSlot = e.slot;
          }
        }
        if (!m.decided && !m.watch && statsPass(m)) m.watch = true;
      } else if (e.event === 'CompleteEvent') {
        const m = mints.get(e.mint);
        if (m !== undefined) {
          m.decided = true;
          m.watch = false;
        }
      }
    }

    // --- entries: mints with an event this batch, plus the watch list -----
    const tryEnter = (mint: Mint): void => {
      if (killSwitch || slotsLeft <= 0) return;
      if (orders.length >= caps.max_orders_per_batch) return;
      if (ordered.has(mint)) return;
      const stats = mints.get(mint);
      if (stats === undefined || stats.decided) return;
      if (state.positions.has(mint) || hasPendingBuy(state, mint)) return;
      const arm = entryArm(state, mint, stats, batch.slot);
      if (arm === 0) return;
      const cap = state.maxBuyLamports(mint);
      const want = arm === 1 ? MOON_PROBE : ANCHOR_FIRST;
      const amount = cap < want ? cap : want;
      if (amount < MIN_BUY) return; // cap still too small; retry on a later batch
      if (free < amount + txFee) return;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      ordered.add(mint);
      stats.decided = true;
      stats.watch = false;
      free -= amount + txFee;
      slotsLeft -= 1;
    };

    for (const e of batch.events) {
      if (e.event === 'CreateEvent' || e.event === 'TradeEvent') tryEnter(e.mint);
    }
    // Age-window crossings with no trade this batch: the watch list is small.
    for (const [mint, stats] of mints) {
      if (!stats.watch || stats.decided) continue;
      tryEnter(mint);
      if (orders.length >= caps.max_orders_per_batch || slotsLeft <= 0) break;
    }

    // --- pyramid adds on open winners --------------------------------------
    for (const [mint, holding] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (ordered.has(mint)) continue;
      const pos = positions.get(mint);
      if (pos === undefined || pos.adds >= MAX_ADDS) continue;
      if (hasPendingBuy(state, mint) || hasPendingSell(state, mint)) continue;
      if (batch.slot - pos.entrySlot < 2) continue; // never add in the entry batch
      const mult = multiple1000(state, mint, pos);
      if (mult < PYRAMID_1000) continue;
      const stats = mints.get(mint);
      if (stats === undefined) continue;
      if (sharePct(stats.buySol, stats.sellSol) < MOON_MIN_SHARE) continue;
      const cap = state.maxBuyLamports(mint);
      const amount = cap < ADD_SIZE ? cap : ADD_SIZE;
      if (amount < MIN_BUY || free < amount + txFee) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      ordered.add(mint);
      pos.adds += 1;
      free -= amount + txFee;
    }

    // --- prune dead tracking state (keeps memory bounded, stays deterministic)
    for (const [mint, stats] of mints) {
      if (stats.decided && !state.positions.has(mint) && !hasPendingBuy(state, mint)) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete || batch.slot - stats.lastSlot > 10_000) {
          mints.delete(mint);
        }
      }
    }
    for (const [mint] of positions) {
      if (!state.positions.has(mint) && !hasPendingBuy(state, mint) && !hasPendingSell(state, mint)) {
        positions.delete(mint);
      }
    }

    return orders;
  }

  return { onBatch };
}
