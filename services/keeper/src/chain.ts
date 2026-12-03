// The keeper's read side of the chain, behind an interface so the scheduler runs against a fake in tests. RpcChain
// is the web3.js implementation: batched account reads (getMultipleAccounts, 100 per request), discriminator-filtered
// getProgramAccounts, the balance, and onAccountChange subscriptions; findAccounts (memcmp filters at any offset) is
// the AI agent's (evidence-agent.ts EvidenceChain): evidence pots by judge, items by market id.
import { Connection, PublicKey } from '@solana/web3.js';

export interface AccountData {
  owner: PublicKey;
  data: Uint8Array;
  lamports: number;
}

export interface Chain {
  /** Accounts in the order asked; null for a missing account. */
  getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]>;
  /** Accounts of `programId` whose data starts with `discriminator` and is `dataSize` bytes long. */
  getProgramAccounts(programId: PublicKey, discriminator: Uint8Array, dataSize: number): Promise<Array<{ pubkey: PublicKey; account: AccountData }>>;
  getBalance(key: PublicKey): Promise<number>;
  /** Calls `onChange` on every confirmed change of `key`; returns the unsubscribe. */
  subscribe(key: PublicKey, onChange: (account: AccountData) => void): () => void;
}

const MAX_MULTIPLE = 100;

export class RpcChain implements Chain {
  constructor(private readonly conn: Connection) {}

  async getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]> {
    const out: (AccountData | null)[] = [];
    for (let i = 0; i < keys.length; i += MAX_MULTIPLE) {
      const infos = await this.conn.getMultipleAccountsInfo(keys.slice(i, i + MAX_MULTIPLE), 'confirmed');
      for (const a of infos) out.push(a ? { owner: a.owner, data: Uint8Array.from(a.data), lamports: a.lamports } : null);
    }
    return out;
  }

  async getProgramAccounts(programId: PublicKey, discriminator: Uint8Array, dataSize: number) {
    const res = await this.conn.getProgramAccounts(programId, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, encoding: 'base64', bytes: Buffer.from(discriminator).toString('base64') } }, { dataSize }],
    });
    return res.map(({ pubkey, account }) => ({
      pubkey,
      account: { owner: account.owner, data: Uint8Array.from(account.data), lamports: account.lamports },
    }));
  }

  async findAccounts(programId: PublicKey, filters: Array<{ offset: number; bytes: Uint8Array }>) {
    const res = await this.conn.getProgramAccounts(programId, {
      commitment: 'confirmed',
      filters: filters.map((f) => ({ memcmp: { offset: f.offset, encoding: 'base64' as const, bytes: Buffer.from(f.bytes).toString('base64') } })),
    });
    return res.map(({ pubkey, account }) => ({
      pubkey,
      account: { owner: account.owner, data: Uint8Array.from(account.data), lamports: account.lamports },
    }));
  }

  getBalance(key: PublicKey): Promise<number> {
    return this.conn.getBalance(key, 'confirmed');
  }

  subscribe(key: PublicKey, onChange: (account: AccountData) => void): () => void {
    const id = this.conn.onAccountChange(
      key,
      (a) => onChange({ owner: a.owner, data: Uint8Array.from(a.data), lamports: a.lamports }),
      { commitment: 'confirmed' },
    );
    return () => {
      void this.conn.removeAccountChangeListener(id).catch(() => undefined);
    };
  }
}
