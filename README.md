# Moonhunter Replay

[![make.fun](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/competitions/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/indra260/two-dollar-replay-bot/rank.svg)](https://make.fun/competitions/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/indra260/two-dollar-replay-bot/reward.svg)](https://make.fun/competitions/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper-trading bot for the make.fun competition
[Two Dollars, One Replay: Paper Bots, Thirty Minutes](https://make.fun/competitions/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b).
It trades 10 SOL of paper money on a replay of pump.fun bonding-curve data.

## Strategy

Two entry arms share one exit machine:

- **Moon arm** — a fresh curve heating up: age 300–900 slots, ≥ 22 distinct
  buyers, ≥ 55% of SOL flow on the buy side, ≥ 3 SOL net inflow, real
  reserves ≥ 1 SOL. Probe 0.05 SOL.
- **Anchor arm** — an older curve still accumulating: age ≥ 900 slots,
  ≥ 20 buyers, ≥ 60% buy share, ≥ 4 SOL net inflow, real reserves 10–65 SOL.
  First buy 0.04 SOL.

Exits: stop-loss −10%, bank half at +10%, trailing stop 10% armed at +15%,
hard exit at 12x, scratch if flat after 20 slots, stale exit after 200 slots
below +10%. Pyramid adds (max 2 × 0.08 SOL) only while the position is ≥ 1.2x
and inflow stays buy-dominated. A 20% equity drawdown from peak trips a kill
switch that stops new entries.

On the dev window the median coin passing the moon filter decays fast
(0.96x by +200 slots, 0.70x by +1000), while ~15–19% reach ≥ 1.2x and a few
reach 2–7x — so losers are scratched fast, winners banked early, and the tail
is ridden with a trailing stop instead of a fixed take-profit.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the strategy (fresh code, written for this bounty).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK shim, vendored unchanged.

## License

MIT — see [LICENSE](LICENSE).
