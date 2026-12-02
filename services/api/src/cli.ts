// Operator CLI: node dist/cli.js <command>
//   migrate              apply database migrations (DATABASE_URL)
//   keygen <file>        write a new Solana keypair (JSON array, mode 0600) and print its PUBLIC key only;
//                        refuses paths inside a git work tree so keys never land in the repo
//   config               print the effective configuration, secrets redacted
//   check                RPC, database, Veiled program and fee payer status
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Keypair, PublicKey } from '@solana/web3.js';
import { makeConnection, rpcStatus } from './chain/rpc.js';
import { describeConfig, loadConfig } from './config.js';
import { Repository } from './db/repository.js';
import { VeiledProgram } from './veiled/program.js';
import { VeiledState } from './veiled/state.js';

function insideGitTree(path: string): boolean {
  let dir = dirname(resolve(path));
  for (;;) {
    if (existsSync(`${dir}/.git`)) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

async function main(argv: string[]) {
  const [cmd, arg] = argv;
  switch (cmd) {
    case 'migrate': {
      const cfg = loadConfig();
      const repo = await Repository.open(cfg.databaseUrl);
      await repo.close();
      console.log(`migrations applied (${cfg.databaseUrl.startsWith('postgres') ? 'postgres' : 'sqlite'})`);
      return;
    }
    case 'keygen': {
      if (!arg) throw new Error('usage: keygen <file>');
      if (existsSync(arg)) throw new Error(`${arg} exists; refusing to overwrite a key`);
      if (insideGitTree(arg)) throw new Error('refusing to write a key inside a git work tree');
      const kp = Keypair.generate();
      writeFileSync(arg, JSON.stringify([...kp.secretKey]), { mode: 0o600 });
      chmodSync(arg, 0o600);
      console.log(kp.publicKey.toBase58());
      return;
    }
    case 'config': {
      console.log(JSON.stringify(describeConfig(loadConfig()), null, 2));
      return;
    }
    case 'check': {
      const cfg = loadConfig();
      const conn = makeConnection(cfg.rpcUrl);
      const out: Record<string, unknown> = { cluster: cfg.cluster, rpc: await rpcStatus(conn) };
      const repo = await Repository.open(cfg.databaseUrl);
      out.db = await repo.ping();
      await repo.close();
      if (cfg.veiledProgramId) {
        const program = VeiledProgram.load(cfg.veiledProgramId, cfg.veiledIdlPath);
        const info = await conn.getAccountInfo(program.programId);
        const state = new VeiledState(program, conn);
        const vc = await state.getConfig().catch((e) => ({ error: (e as Error).message }));
        out.program = { id: program.programId.toBase58(), executable: !!info?.executable, idl: program.idlSource, initialized: !!vc, config: vc };
      }
      if (cfg.relayer.keypair) {
        const pk: PublicKey = cfg.relayer.keypair.publicKey;
        out.feePayer = { address: pk.toBase58(), sol: (await conn.getBalance(pk)) / 1e9 };
      }
      console.log(JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
      return;
    }
    default:
      console.log('commands: migrate | keygen <file> | config | check');
      process.exitCode = cmd ? 1 : 0;
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
