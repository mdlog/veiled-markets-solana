#!/usr/bin/env node
// `veiled-agent`: an evidence agent for Veiled Markets on Solana devnet. Run `veiled-agent help` for the commands.
import { configFromEnv, runAgent } from './agent.js';

runAgent(process.argv.slice(2), configFromEnv()).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
