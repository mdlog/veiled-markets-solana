// Address lookup tables for private trades (spike README, gotcha 9): a transact is 979 B as v0 with ONE table that
// holds the global accounts and the market's accounts; without a table it does not fit (1,503 B). Each table =
// the global entries + up to 30 markets × 8 entries (256 max). A market is appended when it is registered (indexer
// MarketRegistered event) or, at the latest, on its first relay. New entries are usable one slot after extension.
import {
  AddressLookupTableProgram,
  PublicKey,
  type AddressLookupTableAccount,
  type Connection,
  type Keypair,
} from '@solana/web3.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Repository } from '../db/repository.js';
import type { TxSender } from './sender.js';

const MAX_ENTRIES = 256;
const EXTEND_CHUNK = 20;

type Rpc = Pick<Connection, 'getAddressLookupTable' | 'getSlot'>;

export interface AltManagerOptions {
  rpc: Rpc;
  repo: Repository;
  payer: Keypair;
  sender: TxSender;
  log: FastifyBaseLogger;
}

export class AltManager {
  private cache = new Map<string, AddressLookupTableAccount>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: AltManagerOptions) {}

  /** Serializes table writes (one authority, and two relays for a new market must not both extend). */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  async addresses(): Promise<string[]> {
    return (await this.opts.repo.listAlts()).map((a) => a.address);
  }

  async table(address: string, fresh = false): Promise<AddressLookupTableAccount> {
    const hit = this.cache.get(address);
    if (hit && !fresh) return hit;
    const res = await this.opts.rpc.getAddressLookupTable(new PublicKey(address), { commitment: 'confirmed' });
    if (!res.value) throw new Error(`lookup table ${address} not found`);
    this.cache.set(address, res.value);
    return res.value;
  }

  /** The table holding `market`'s accounts, creating or extending one if needed. */
  ensureMarket(market: string, global: PublicKey[], marketKeys: PublicKey[]): Promise<AddressLookupTableAccount> {
    return this.exclusive(async () => {
      const known = await this.opts.repo.getMarketAlt(market);
      if (known) {
        const t = await this.table(known.alt);
        if (marketKeys.every((k) => t.state.addresses.some((a) => a.equals(k)))) return t;
        // The table is missing some of this market's keys (e.g. creator_usdc changed): append them.
        return this.extend(t.key.toBase58(), market, marketKeys.filter((k) => !t.state.addresses.some((a) => a.equals(k))));
      }
      const tables = await this.opts.repo.listAlts();
      const withRoom = [...tables].reverse().find((t) => t.entries + marketKeys.length <= MAX_ENTRIES);
      const address = withRoom ? withRoom.address : await this.create(global);
      // Only what the table lacks (a new table already holds the global keys, e.g. the active tree).
      const t = await this.table(address, true);
      return this.extend(address, market, marketKeys.filter((k) => !t.state.addresses.some((a) => a.equals(k))));
    });
  }

  private async create(global: PublicKey[]): Promise<string> {
    const recentSlot = await this.opts.rpc.getSlot('finalized');
    const [createIx, address] = AddressLookupTableProgram.createLookupTable({
      authority: this.opts.payer.publicKey,
      payer: this.opts.payer.publicKey,
      recentSlot,
    });
    const first = global.slice(0, EXTEND_CHUNK);
    const extendIx = AddressLookupTableProgram.extendLookupTable({
      lookupTable: address,
      authority: this.opts.payer.publicKey,
      payer: this.opts.payer.publicKey,
      addresses: first,
    });
    const { signature } = await this.opts.sender.run([createIx, extendIx], [], 200_000);
    await this.opts.repo.upsertAlt(address.toBase58(), 'combined', first.length);
    this.opts.log.info({ alt: address.toBase58(), signature, entries: first.length }, 'created address lookup table');
    if (global.length > first.length) await this.append(address, global.slice(first.length));
    return address.toBase58();
  }

  private async append(table: PublicKey, keys: PublicKey[]): Promise<number> {
    let slot = 0;
    for (let i = 0; i < keys.length; i += EXTEND_CHUNK) {
      const ix = AddressLookupTableProgram.extendLookupTable({
        lookupTable: table,
        authority: this.opts.payer.publicKey,
        payer: this.opts.payer.publicKey,
        addresses: keys.slice(i, i + EXTEND_CHUNK),
      });
      slot = (await this.opts.sender.run([ix], [], 200_000)).slot;
    }
    const t = await this.waitUsable(table.toBase58(), slot);
    await this.opts.repo.upsertAlt(table.toBase58(), 'combined', t.state.addresses.length);
    return slot;
  }

  private async extend(address: string, market: string, keys: PublicKey[]): Promise<AddressLookupTableAccount> {
    const slot = keys.length ? await this.append(new PublicKey(address), keys) : await this.opts.rpc.getSlot('confirmed');
    await this.opts.repo.setMarketAlt(market, address, slot);
    this.opts.log.info({ alt: address, market, added: keys.length }, 'lookup table extended for market');
    return this.table(address, true);
  }

  /** Entries added in slot S can be used from slot S+1. */
  private async waitUsable(address: string, extendedSlot: number): Promise<AddressLookupTableAccount> {
    for (let i = 0; i < 40; i++) {
      const slot = await this.opts.rpc.getSlot('confirmed');
      if (slot > extendedSlot) return this.table(address, true);
      await new Promise((r) => setTimeout(r, 250));
    }
    return this.table(address, true);
  }
}
