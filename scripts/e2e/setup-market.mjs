#!/usr/bin/env node
// Creates the pm-AMM side of the localnet harness with the real pm-AMM program: a 6-decimal collateral mint
// (localnet "USDC"), the protocol DAO's token account, one binary market with liquidity, and a few public swaps so
// the index, Radar and price history have data. Writes $E2E_DIR/localnet.json. Uses pm-AMM's own instruction
// builders (@pm-amm/sdk), resolved from services/api/node_modules.
//
//   node scripts/e2e/setup-market.mjs            (after start-localnet.sh)
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../services/api/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, ComputeBudgetProgram } = require('@solana/web3.js');
const spl = require('@solana/spl-token');
const pm = require('@pm-amm/sdk');

const E2E_DIR = process.env.E2E_DIR;
const RPC = process.env.E2E_RPC;
if (!E2E_DIR || !RPC) throw new Error('source scripts/e2e/env.sh first (E2E_DIR, E2E_RPC)');

const conn = new Connection(RPC, 'confirmed');
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${E2E_DIR}/admin.json`, 'utf8'))));
const PM_AMM = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const send = (ixs, signers = []) =>
  sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs), [admin, ...signers], {
    commitment: 'confirmed',
  });

async function main() {
  // Collateral: a fresh 6-decimal mint, admin is the mint authority (localnet only).
  const usdc = await spl.createMint(conn, admin, admin.publicKey, null, 6);
  const adminUsdc = await spl.getOrCreateAssociatedTokenAccount(conn, admin, usdc, admin.publicKey);
  await spl.mintTo(conn, admin, usdc, adminUsdc.address, admin, 10_000_000_000_000n); // 10M
  // pm-AMM pays half of each swap fee to the protocol DAO's token account for the collateral mint.
  const daoUsdc = await spl.getOrCreateAssociatedTokenAccount(conn, admin, usdc, pm.PROTOCOL_DAO, true);

  // A second trader with funds, so Radar shows more than the creator.
  const trader = Keypair.generate();
  await send([require('@solana/web3.js').SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: trader.publicKey, lamports: 1_000_000_000 })]);
  const traderUsdc = await spl.getOrCreateAssociatedTokenAccount(conn, admin, usdc, trader.publicKey);
  await spl.mintTo(conn, admin, usdc, traderUsdc.address, admin, 1_000_000_000n); // 1,000

  const client = pm.PmAmmClient.readOnly(conn, PM_AMM, usdc);
  const marketId = BigInt(pm.randomU48());
  const market = pm.deriveMarketPda(PM_AMM, marketId);
  const endTs = Math.floor(Date.now() / 1000) + 3 * 86_400;
  const name = 'Localnet: will the e2e harness pass?';
  await send([await pm.buildInitializeMarket(client.ctx, { authority: admin.publicKey, marketId, endTs, name, initialPriceBps: 5000 })]);
  await send([await pm.buildDepositLiquidity(client.ctx, { signer: admin.publicKey, market, amount: 5_000_000_000n })]); // 5,000

  // Public trades: the trader buys YES twice and NO once (needs its YES/NO ATAs first).
  const yesMint = pm.deriveYesMint(PM_AMM, market);
  const noMint = pm.deriveNoMint(PM_AMM, market);
  for (const owner of [trader.publicKey, admin.publicKey]) {
    for (const m of [yesMint, noMint]) await spl.getOrCreateAssociatedTokenAccount(conn, admin, m, owner);
  }
  const swaps = [];
  for (const [direction, amountIn] of [['usdcToYes', 25_000_000n], ['usdcToYes', 40_000_000n], ['usdcToNo', 15_000_000n]]) {
    const ix = await pm.buildSwap(client.ctx, { signer: trader.publicKey, market, direction, amountIn, minOutput: 1n, creatorAuthority: admin.publicKey });
    swaps.push(await send([ix], [trader]));
  }

  const out = {
    rpc: RPC,
    usdcMint: usdc.toBase58(),
    daoUsdc: daoUsdc.address.toBase58(),
    admin: admin.publicKey.toBase58(),
    trader: trader.publicKey.toBase58(),
    market: market.toBase58(),
    marketId: marketId.toString(),
    yesMint: yesMint.toBase58(),
    noMint: noMint.toBase58(),
    endTs,
    swaps,
  };
  writeFileSync(`${E2E_DIR}/localnet.json`, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ market: out.market, usdcMint: out.usdcMint, trader: out.trader, swaps: swaps.length }));
}

main().catch((e) => {
  console.error('setup-market failed:', e.message);
  if (e.logs) console.error(e.logs.slice(-15).join('\n'));
  process.exit(1);
});
