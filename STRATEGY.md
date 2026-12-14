# Strategy notes

## Idea

Chasing launch spikes buys the top: the median pump.fun coin peaks within a few
slots and bleeds, and forward drift after surges is negative once curve fees and
2-slot latency are paid. The family with positive expectancy is the dip-bounce of
a coin that already proved demand (peak at least ~3x create price, meaningful real
reserves, several distinct buyers): when a 20-35% dip from that peak starts
absorbing fresh buy flow again, a bounce — sometimes a run to curve completion —
follows often enough to pay the fees. Profit is concentrated in a small number of
runner coins by design; the loss side is kept small with a -16% stop, a
profit-protection stop after the +18% partial, and a per-coin loss circuit
breaker (a stopped-out coin is never re-entered).

## Tuning path (dev window, `makefun grade-local --driver process`)

1. v1, wider dip band (peak >= 3.0x, dip 18-38%, stake 0.9 SOL, TP +20%):
   about +3.38 SOL net, top coin +4.31 SOL, net without the top coin about
   -0.92 SOL — the wider band admitted weaker dips.
2. v2, tightened to the proven region (peak >= 3.2x, dip 20-35%, stake 0.8 SOL,
   surge multiplier 2.6, TP +18%): **+4.253 SOL**, 57 round trips, 6.6% max
   drawdown, +3.792 SOL at 2x fees.
3. v3, faster pyramid (initial 0.2 SOL, adds of 0.25 SOL): **+4.459 SOL**,
   56 round trips, 151 fills, 6.6% max drawdown, +3.958 SOL at 2x fees.
4. v4, stake cap 0.9 SOL: +4.466 SOL but drawdown up to 7.1% — a marginal,
   concentration-driven gain, rejected in favour of v3's lower drawdown on an
   unseen final window.

Every grade reproduced on the L1 regrade (deterministic). Execution is a single
pass over the batch stream with bounded per-coin tick history (600 ticks), far
inside the 1800s wall budget.

## Caveats

The final grade runs on a fresh 6-hour window collected after entries close, so
the dev number overstates what to expect: the dev profit is concentrated in a
few runner coins (net without the top coin is negative), and a quiet final
window with no organic runners would leave the bot near its small loss side.
The guardrails (>= 20 coins with a >= 0.01 SOL round trip, drawdown <= 50%) are
met with wide margin on dev (56 round trips, 6.6% drawdown), with probe round
trips as a backstop if dip entries are scarce.
