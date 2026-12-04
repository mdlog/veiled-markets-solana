// An evidence agent for Veiled's evidence pots (docs/solana/EVIDENCE-DESIGN.md; app/public/skill.md): the SDK's
// `veiled-agent` (packages/sdk/src/agent), run from the repository with the prover files of circuits/build. It reads
// the pots, sends one piece of evidence privately (EVIDENCE_COMMIT through the shielded pool, relayed: the agent's
// wallet never appears in the venue transaction), takes the advance of evidence judged new before the result (design
// §3.5) and claims what judged evidence earned (EVIDENCE_CLAIM, back into the pool).
//
//   source scripts/devnet/env.sh            # or set VEILED_API / DEVNET_RPC yourself
//   export AGENT_KEYPAIR=/path/to/a-devnet-keypair.json
//   node scripts/devnet/run.mjs evidence-agent pots                                     # markets with an open pot
//   node scripts/devnet/run.mjs evidence-agent show <market id>                         # pot, forecast, items, payouts
//   node scripts/devnet/run.mjs evidence-agent send <market id> --note "…" [--link https://…]…
//   node scripts/devnet/run.mjs evidence-agent advance [<market id>]                    # the advance of items judged new
//   node scripts/devnet/run.mjs evidence-agent claim [<market id>]                      # every claimable item (the rest)
//   node scripts/devnet/run.mjs evidence-agent balance                                  # private notes, what each stake pays
//   node scripts/devnet/run.mjs evidence-agent deposit [mUSDC]                          # public deposit into the pool (default 10)
//
// The text and salt of each send are kept in $AGENT_DIR/sent.json (mode 600; default $DEVNET_DIR/evidence-agent). The
// key is read by path and never printed; only public keys, amounts and transaction links are.
import { configFromEnv, runAgent } from '../../packages/sdk/src/agent/agent.js';

const REPO = process.env.REPO ?? new URL('../..', import.meta.url).pathname;
const cfg = configFromEnv({
  ...process.env,
  VEILED_API: process.env.VEILED_API ?? process.env.DEVNET_API,
  AGENT_DIR: process.env.AGENT_DIR ?? `${process.env.DEVNET_DIR ?? '.'}/evidence-agent`,
});
cfg.prover = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };

runAgent(process.argv.slice(2), cfg).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
