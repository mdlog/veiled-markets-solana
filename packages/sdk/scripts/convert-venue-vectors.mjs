#!/usr/bin/env node
// Converts solana/crates/veiled-fpmm/vectors/near_vectors.txt (format documented in that crate's
// tests/vectors.rs) into test/vectors/venue-math.json for the TS math twin test.
// Usage: node scripts/convert-venue-vectors.mjs [input.txt] [output.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const input = resolve(process.argv[2] ?? resolve(here, '../../../solana/crates/veiled-fpmm/vectors/near_vectors.txt'));
const output = resolve(process.argv[3] ?? resolve(here, '../test/vectors/venue-math.json'));

const ERRORS = {
  ERR_POOL_DEPLETED: 'PoolDepleted',
  ERR_POOL_UNDERFLOW: 'PoolUnderflow',
  ERR_EMPTY_POOL: 'EmptyPool',
  ERR_SLIPPAGE: 'Slippage',
  ERR_OVERFLOW: 'Overflow',
};
const arr = (s) => s.replace(/^\[|\]$/g, '').split(',');

function parse(line, lineNo) {
  const [inputPart, expectedPart] = line.split(' => ');
  if (!expectedPart) throw new Error(`line ${lineNo}: no ' => '`);
  const [fn, ...a] = inputPart.split(' ');
  const error = ERRORS[expectedPart];
  const expect = error ? { error } : { ok: expectedPart };
  switch (fn) {
    case 'fpmm_buy':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), outcome: Number(a[2]), amount: a[3], expect };
    case 'try_sell':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), outcome: Number(a[2]), amount: a[3], expect };
    case 'sell_max_tokens':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), outcome: Number(a[2]), shares: a[3], minTokens: a[4], expect };
    case 'add_liquidity':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), totalLpShares: a[2], amount: a[3], expect };
    case 'collateral_after_sell':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), outcome: Number(a[2]), amount: a[3], expect };
    case 'prices_bps':
      return { fn, reserves: arr(a[0]), n: Number(a[1]), expect };
    default:
      throw new Error(`line ${lineNo}: unknown function ${fn}`);
  }
}

const cases = [];
const lines = readFileSync(input, 'utf8').split('\n');
lines.forEach((raw, i) => {
  const line = raw.trim();
  if (line && !line.startsWith('#')) cases.push(parse(line, i + 1));
});

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify({ source: 'solana/crates/veiled-fpmm/vectors/near_vectors.txt', count: cases.length, cases }, null, 1) + '\n');
console.log(`wrote ${cases.length} cases to ${output}`);
