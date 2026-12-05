// Moonhunter Replay — entrypoint. The strategy lives in strategy.ts;
// this file only wires it to the harness. Run by the grader as
// `node /bot/main.ts` with this directory mounted at /bot.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
