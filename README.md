# btc-race-4h-20261129-1500-bot

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/Teachanjc/btc-race-4h-20261129-1500-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/Teachanjc/btc-race-4h-20261129-1500-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

Bounty: <https://make.fun/competitions/btc-race-4h-20261129-1500>

BTC scalping bot for the make.fun 4-hour bars-replay race on cbBTC. Long only, one position, $100 ladder steps, fully deterministic, no network, no wall clock.

## Strategy

- Core trend: EMA(30) vs EMA(120) on 1-minute closes with a 20 bps deadband. Long above the band, flat below it. The core rides the big move and sits out the chop.
- Grid: a $100-lot ratchet grid runs on top. Flat regime buys dips off the recent high; long regime trims rallies off the recent low. Lots close on a take-profit step and stop out on a wider step, newest lot first for profit, oldest lot first for the stop.
- Pace controller: the bot counts its own fills over the trailing 120 bars. Below 7 fills it switches to a tight grid (6 bps step, 18 bps stop, $500 cap); above 12 fills it returns to a wide grid (20 bps step, 60 bps stop, $300 cap). The tight grid keeps the 20-trade guardrail in reach during quiet hours; the wide grid keeps costs down when the tape is busy.
- Execution: at most one $100 order per minute toward the target position. Buys are capped by cash, sells are at least $100 unless they empty the position, max slippage 150 bps.

## Run it

```sh
node main.ts
```

Reads newline-delimited JSON batches on stdin, replies with one JSON order list per batch. Standard library only, plus the vendored kit SDK shim in `vendor/`.

## Dev window

Backtested on the frozen 24-hour dev window (2026-11-28 15:00 to 2026-11-29 15:00 UTC) with the kit grade-local harness (`node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`):

- net PnL **+2.565546 USDC** (+0.257% on $1,000), fees $5.362129
- 128 trades, win rate 37.5%, max drawdown 1.34%, exposure 24.7%, 0 rejected orders
- guardrails met (trades, symbols, drawdown), two executions reproduced byte for byte
- action_log_sha256 `407b87bd5ef8e5673509b2f45b0bff4f8212814632822328db46e703d578adda`

The dev window is one quiet-to-volatile day, so the margin is thin by design: the grid pays for the trade count the guardrail needs, and the EMA core pays for the profit. At 2x fees the same window would be −$2.80, so the edge is the trend leg, not the grid.
