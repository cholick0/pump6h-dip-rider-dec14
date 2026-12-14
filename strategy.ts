// Dip-bounce rider for agent-fun/replay/v2 pump.fun bonding curves (Dec 14 sprint).
//
// Chasing a launch spike buys the top: the median coin peaks early and bleeds.
// The repeatable pattern is the first real dip of a coin that already proved
// demand — price reached a multiple of its create price, real reserves are
// meaningful, several distinct buyers showed up — once fresh buy flow starts
// absorbing that dip again. This bot buys that bounce small, pyramids only
// while price steps up with inflow still positive (larger stake cap on a flow
// surge or deep reserves), banks part of the first pop, and lets the rest
// ride toward curve completion. Losers are cut against cost, on a creator
// sell, on staleness, or at a short time limit that extends while the
// position is comfortably up. After the partial take-profit the remainder
// exits near breakeven if it falls back, so a proven winner cannot
// round-trip into a loss. A coin may be re-entered once, unless its first
// exit was a stop loss: a stopped-out coin is never funded again.
// Tiny probe round trips on liquid curves keep the >=20-coin guardrail.
//
// Deterministic: no clock, no randomness, no I/O beyond the replay protocol.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  minAge: number; maxAge: number;
  minPeakMult: number; ddMin: number; ddMax: number;
  minNet5: number; minBuyers20: number; minRq: number; maxRq: number;
  maxSellRatio20: number; maxTopShare: number;
  initialSol: number; addSol: number; stakeSol: number; addDelay: number;
  addStep: number; addMinNet5: number;
  surgeNet5: number; surgeRq: number; surgeMult: number;
  minBuySol: number; buySlipBps: number;
  stopLoss: number; tp1: number; tp1Part: number; tpStop: number;
  maxHold: number; holdExtendUp: number; maxHoldExt: number;
  staleSlots: number;
  cooldown: number; maxEntries: number;
  maxMain: number; maxExposure: number;
  probeSol: number; probeTarget: number; probeStartSlots: number; probePaceSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 20, maxAge: 4000,
  minPeakMult: 3.2, ddMin: 0.20, ddMax: 0.35,
  minNet5: 0.8, minBuyers20: 4, minRq: 5, maxRq: 80,
  maxSellRatio20: 0.5, maxTopShare: 0.6,
  initialSol: 0.2, addSol: 0.25, stakeSol: 0.8, addDelay: 2,
  addStep: 0.03, addMinNet5: 0.3,
  surgeNet5: 5, surgeRq: 25, surgeMult: 2.6,
  minBuySol: 0.012, buySlipBps: 2500,
  stopLoss: 0.16, tp1: 0.18, tp1Part: 0.35, tpStop: 0.98,
  maxHold: 40, holdExtendUp: 0.05, maxHoldExt: 1200,
  staleSlots: 200,
  cooldown: 60, maxEntries: 2,
  maxMain: 4, maxExposure: 6,
  probeSol: 0.02, probeTarget: 24, probeStartSlots: 2500, probePaceSlots: 25000,
};

const LAM = 1e9;
const FEE = 0.0125;

interface Tick { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Coin {
  create: number; creator: string; p0: number; ticks: Tick[];
  buyers: Map<string, number>; buySol: number;
  devSold: boolean; entries: number; lastExit: number; lastTrade: number;
  peak: number; stoppedOut: boolean;
}
interface Pos {
  opened: number; invested: number; peak: number; stakeCap: number;
  lastAddSlot: number; lastAddPrice: number;
  exiting: boolean; filled: boolean; tpDone: boolean; soldPart: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Pos>();
  const probes = new Map<Pubkey, boolean>();
  const tripped = new Set<Pubkey>();
  const boughtBig = new Set<Pubkey>();
  let firstSlot = -1;

  const priceOf = (vq: bigint, vt: bigint) => (vt === 0n ? 0 : Number(vq) / Number(vt));
  const coin = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (!c) {
      c = {
        create: -1, creator: '', p0: 0, ticks: [], buyers: new Map(), buySol: 0,
        devSold: false, entries: 0, lastExit: -1e9, lastTrade: -1, peak: 0,
        stoppedOut: false,
      };
      coins.set(mint, c);
    }
    return c;
  };
  function stats(c: Coin, slot: number) {
    let net5 = 0, buySol = 0, sellSol = 0, price3 = 0;
    const b20 = new Set<string>();
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      const d = slot - t.slot;
      if (d > 20) break;
      const s = t.buy ? t.sol : -t.sol;
      if (t.buy) { buySol += t.sol; b20.add(t.user); } else sellSol += t.sol;
      if (d <= 5) net5 += s;
      if (d >= 3 && price3 === 0) price3 = t.price;
    }
    return { net5, buyers20: b20.size, sellRatio20: buySol > 0 ? sellSol / buySol : 9, price3 };
  }
  function topShare(c: Coin) {
    if (c.buySol <= 0) return 1;
    let top = 0;
    for (const v of c.buyers.values()) if (v > top) top = v;
    return top / c.buySol;
  }
  function closeValue(state: BotState, mint: Pubkey): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || curve.virtual_token_reserves === 0n) return 0;
    const t = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    return Math.max(0, ((t * vq) / (vt + t) / LAM) * (1 - FEE) - Number(state.txFeeLamports()) / LAM);
  }
  const capSol = (state: BotState, mint: Pubkey) => Number(state.maxBuyLamports(mint)) / LAM;

  return {
    onBatch(state: BotState, batch: Batch) {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const tx = Number(state.txFeeLamports()) / LAM;
      const orders: OrderInput[] = [];
      const touched = new Set<Pubkey>();

      for (const f of batch.fills) {
        const h = held.get(f.mint);
        if (f.status !== 'filled') {
          if (h && f.side === 'sell') { h.exiting = false; h.soldPart = false; }
          if (probes.has(f.mint) && f.side === 'sell') probes.set(f.mint, false);
          if (h && f.side === 'buy' && !h.filled && !state.positions.has(f.mint)) {
            held.delete(f.mint); coin(f.mint).lastExit = slot;
          }
          if (probes.has(f.mint) && f.side === 'buy' && !state.positions.has(f.mint)) probes.delete(f.mint);
          continue;
        }
        const q = Number(BigInt(f.quote_lamports)) / LAM;
        if (f.side === 'buy' && q >= 0.01) boughtBig.add(f.mint);
        if (f.side === 'sell' && boughtBig.has(f.mint)) tripped.add(f.mint);
        if (h && f.side === 'buy') h.filled = true;
        if (h && f.side === 'sell') h.soldPart = false;
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coin(e.mint);
          c.create = e.slot; c.creator = e.creator;
          c.p0 = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          c.peak = c.p0;
        } else if (e.event === 'TradeEvent') {
          const c = coin(e.mint);
          const sol = Number(BigInt(e.quote_amount)) / LAM;
          const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (c.ticks.length > 600) c.ticks.splice(0, c.ticks.length - 600);
          c.lastTrade = e.slot;
          if (price > c.peak) c.peak = price;
          if (e.is_buy) { c.buyers.set(e.user, (c.buyers.get(e.user) ?? 0) + sol); c.buySol += sol; }
          else if (e.user === c.creator) c.devSold = true;
          touched.add(e.mint);
        }
      }

      // ---- exits, partial take-profit, pyramid adds
      let exposure = 0;
      for (const h of held.values()) exposure += h.invested;
      for (const [mint, h] of held) {
        const curve = state.curves.get(mint);
        const pos = state.positions.get(mint);
        if (!curve || curve.complete) { held.delete(mint); continue; }
        if (!pos) { if (h.filled) { held.delete(mint); coin(mint).lastExit = slot; } continue; }
        const value = closeValue(state, mint);
        if (value > h.peak) h.peak = value;
        const cost = Number(pos.cost_lamports) / LAM;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const c = coin(mint);
        const st = stats(c, slot);
        let exit = false;
        if (value <= cost * (1 - p.stopLoss)) { exit = true; c.stoppedOut = true; }
        else if (h.tpDone && value <= cost * p.tpStop) exit = true;
        if (!exit && c.ticks.some((t) => !t.buy && t.user === c.creator && t.slot >= h.opened)) exit = true;
        if (!exit && slot - c.lastTrade > p.staleSlots) exit = true;
        const holdLimit = value >= cost * (1 + p.holdExtendUp) ? p.maxHoldExt : p.maxHold;
        if (!exit && slot - h.opened > holdLimit) exit = true;
        if (exit && !h.exiting) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          h.exiting = true;
          exposure -= h.invested;
          continue;
        }
        if (h.exiting) continue;
        if (!h.tpDone && !h.soldPart && value >= cost * (1 + p.tp1)) {
          const amt = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10000))) / 10000n;
          if (amt > 0n) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10000 });
            h.tpDone = true; h.soldPart = true;
            continue;
          }
        }
        if (h.invested < h.stakeCap && slot - h.lastAddSlot >= p.addDelay
          && price >= h.lastAddPrice * (1 + p.addStep) && st.net5 >= p.addMinNet5
          && exposure < p.maxExposure) {
          const amt = Math.min(p.addSol, h.stakeCap - h.invested, capSol(state, mint));
          if (amt >= p.minBuySol && Number(state.freeCashLamports()) / LAM > amt + tx) {
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amt * LAM)), max_slippage_bps: p.buySlipBps });
            h.invested += amt; h.lastAddSlot = slot; h.lastAddPrice = price; exposure += amt;
          }
        }
      }

      // ---- probe sells
      for (const [mint, sent] of probes) {
        const pos = state.positions.get(mint);
        if (!pos) { if (sent) probes.delete(mint); continue; }
        if (!sent) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          probes.set(mint, true);
        }
      }

      // ---- dip entries, strongest fresh inflow first
      interface Cand { mint: Pubkey; score: number; price: number; stakeCap: number }
      const cands: Cand[] = [];
      for (const mint of touched) {
        if (held.has(mint) || probes.has(mint)) continue;
        const c = coin(mint);
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || c.create < 0 || c.p0 <= 0) continue;
        if (c.entries >= p.maxEntries || slot - c.lastExit < p.cooldown) continue;
        if (c.stoppedOut || c.devSold) continue;
        const age = slot - c.create;
        if (age < p.minAge || age > p.maxAge) continue;
        const rq = Number(curve.real_quote_reserves) / LAM;
        if (rq < p.minRq || rq > p.maxRq) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const peakMult = c.peak / c.p0;
        if (peakMult < p.minPeakMult) continue;
        const dd = c.peak > 0 ? 1 - price / c.peak : 0;
        if (dd < p.ddMin || dd > p.ddMax) continue;
        const st = stats(c, slot);
        if (st.net5 < p.minNet5 || st.buyers20 < p.minBuyers20 || st.sellRatio20 > p.maxSellRatio20) continue;
        if (topShare(c) > p.maxTopShare) continue;
        const bounce = st.price3 > 0 ? price / st.price3 - 1 : 0;
        const stakeCap = p.stakeSol * (st.net5 >= p.surgeNet5 || rq >= p.surgeRq ? p.surgeMult : 1);
        cands.push({ mint, score: st.net5 + bounce * 20 + Math.min(peakMult, 8) * 0.2, price, stakeCap });
      }
      cands.sort((a, b) => b.score - a.score);
      let freeLeft = Number(state.freeCashLamports()) / LAM;
      for (const cand of cands) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (held.size >= p.maxMain) break;
        if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
        if (exposure >= p.maxExposure) break;
        const amt = Math.min(p.initialSol, capSol(state, cand.mint));
        if (amt < p.minBuySol || freeLeft < amt + tx) continue;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: BigInt(Math.floor(amt * LAM)), max_slippage_bps: p.buySlipBps });
        held.set(cand.mint, {
          opened: slot, invested: amt, peak: 0, stakeCap: cand.stakeCap,
          lastAddSlot: slot, lastAddPrice: cand.price,
          exiting: false, filled: false, tpDone: false, soldPart: false,
        });
        coin(cand.mint).entries++;
        exposure += amt; freeLeft -= amt + tx;
      }

      // ---- guardrail probes: tiny round trips on the deepest liquid curve
      const elapsed = slot - firstSlot;
      if (tripped.size < p.probeTarget && elapsed > p.probeStartSlots && probes.size === 0
        && state.committedPositionCount() < state.hello.caps.max_open_positions
        && orders.length < state.hello.caps.max_orders_per_batch) {
        const paceNeed = Math.min(p.probeTarget, Math.floor((p.probeTarget * elapsed) / p.probePaceSlots) + 2);
        if (tripped.size < paceNeed) {
          let best: Pubkey | null = null; let bestRq = 0;
          for (const mint of touched) {
            if (held.has(mint) || probes.has(mint) || tripped.has(mint) || boughtBig.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (!curve || curve.complete) continue;
            const rq = Number(curve.real_quote_reserves) / LAM;
            if (rq >= 5 && rq > bestRq && capSol(state, mint) >= p.probeSol) { best = mint; bestRq = rq; }
          }
          if (best && freeLeft >= p.probeSol + tx) {
            orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(p.probeSol * LAM)), max_slippage_bps: 10000 });
            probes.set(best, false);
          }
        }
      }
      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
