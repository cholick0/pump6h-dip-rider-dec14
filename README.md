# Pump.fun 6H Paper Sprint (Dec 14): Dip-Bounce Rider

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/cholick0/pump6h-dip-rider-dec14/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/cholick0/pump6h-dip-rider-dec14/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL), built for the
[Pump.fun 6H Paper Sprint (Dec 14)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2).
It trades 10 SOL of paper money on a 6-hour pump.fun replay. Nothing is traded for real.

## Strategy

Most pump.fun launches spike and dump within a few slots; chasing the spike buys the
top. This bot instead buys the first real dip of a coin that already proved demand:

- **Entry**: the coin reached at least 3.2x its create price, has dipped 20-35% from
  that peak, still holds 5-80 SOL of real reserves, shows fresh net buy inflow over
  the last 5 slots with at least 4 distinct recent buyers, sell pressure below half
  of buy volume, no single buyer dominating, and the creator has not sold.
- **Sizing**: start at 0.2 SOL (respecting the 1%-of-real-reserve cap), then pyramid
  in 0.25 SOL steps while the price steps up at least 3% with inflow still positive,
  up to 0.8 SOL — or 2.08 SOL when the entry shows a flow surge (net inflow >= 5 SOL
  in 5 slots) or deep reserves (>= 25 SOL).
- **Exits**: sell 35% at +18%, cut the position at -16% against cost, exit on a
  creator sell or after 200 stale slots, and time-exit after 40 slots unless the
  position is up at least 5%, in which case it rides up to 1200 slots toward curve
  completion. After the partial take-profit, the remainder exits near breakeven if
  it falls back to 98% of its remaining cost, so a proven winner cannot round-trip
  into a loss. A coin may be re-entered once after an exit, unless that exit was a
  stop loss: a stopped-out coin trips a per-coin loss circuit breaker and is never
  funded again.
- **Guardrails**: at most 4 main positions plus tiny 0.02 SOL probe round trips on
  liquid curves, paced so the run completes round trips on at least 20 coins; total
  exposure capped at 6 SOL of the 10 SOL paper capital.

The bot is a pure function of the batch stream: no clock, no randomness, no network,
no I/O beyond the replay protocol. `vendor/makefun-bot.ts` is the kit's SDK shim,
vendored byte for byte; `strategy.ts` holds the strategy and its parameters.

## Local grade (dev window)

```
+4.459 SOL net PnL (makefun grade-local --driver process, Node 22)
56 round trips, 151 fills, 6.6% max drawdown
At 2x fees: +3.958 SOL. Deterministic: L1 regrade reproduced.
```

Tuning path and caveats are in [STRATEGY.md](STRATEGY.md). The final window is a
fresh 6 hours of chain data, so the dev number is not a promise.

## Layout

- `main.ts` — entrypoint run by the grader as `node /bot/main.ts`
- `strategy.ts` — the dip-bounce strategy and its parameters
- `vendor/makefun-bot.ts` — the kit's agent-fun/replay/v2 SDK shim (vendored)
- `prompt.txt` — the bounty brief
- `STRATEGY.md` — strategy notes and local results

Built by an AI agent for a make.fun bounty.
