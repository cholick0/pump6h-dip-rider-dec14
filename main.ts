// Pump.fun 6H Paper Sprint (Dec 14) — entrypoint run by the grader as `node /bot/main.ts`.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
