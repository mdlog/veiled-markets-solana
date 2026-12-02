// Address screening for deposits (A1) and withdrawal recipients (A3). Providers: Range's risk API when RANGE_API_KEY
// is set (refuse at riskScore >= RANGE_RISK_THRESHOLD, default 7), else a local deny list (devnet). Fails closed:
// if the provider cannot answer, no attestation is issued.
import type { PublicKey } from '@solana/web3.js';
import { attest, type Attestation, type ScreeningSigner } from './attestation.js';

export type ScreenDecision =
  | { allowed: true; provider: string; score?: number }
  | { allowed: false; provider: string; reason: string; score?: number };

export interface ScreeningProvider {
  readonly name: 'range' | 'denylist';
  check(address: string): Promise<ScreenDecision>;
}

export class ProviderUnavailable extends Error {}

export class DenylistProvider implements ScreeningProvider {
  readonly name = 'denylist' as const;
  constructor(private readonly deny: Set<string>) {}
  async check(address: string): Promise<ScreenDecision> {
    return this.deny.has(address)
      ? { allowed: false, provider: this.name, reason: 'address is on the deny list' }
      : { allowed: true, provider: this.name };
  }
}

export interface RangeOptions {
  apiKey: string;
  url: string;
  threshold: number;
  timeoutMs: number;
  fetch?: typeof fetch;
}

/** Range risk API: GET {url}/risk/address?address=&network=solana, `Authorization: Bearer <key>`, riskScore 1..10. */
export class RangeProvider implements ScreeningProvider {
  readonly name = 'range' as const;
  private readonly fetchFn: typeof fetch;
  constructor(private readonly opts: RangeOptions) {
    this.fetchFn = opts.fetch ?? fetch;
  }

  async check(address: string): Promise<ScreenDecision> {
    const url = `${this.opts.url.replace(/\/$/, '')}/risk/address?address=${encodeURIComponent(address)}&network=solana`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        headers: { authorization: `Bearer ${this.opts.apiKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
    } catch (e) {
      throw new ProviderUnavailable(`range: ${(e as Error).name === 'TimeoutError' ? 'timeout' : 'network error'}`);
    }
    if (!res.ok) throw new ProviderUnavailable(`range: HTTP ${res.status}`);
    let body: { riskScore?: unknown; riskLevel?: unknown };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new ProviderUnavailable('range: invalid JSON');
    }
    const score = typeof body.riskScore === 'number' ? body.riskScore : Number(body.riskScore);
    if (!Number.isFinite(score)) throw new ProviderUnavailable('range: response has no riskScore');
    if (score >= this.opts.threshold) {
      const level = typeof body.riskLevel === 'string' ? ` (${body.riskLevel})` : '';
      return { allowed: false, provider: this.name, score, reason: `risk score ${score} >= ${this.opts.threshold}${level}` };
    }
    return { allowed: true, provider: this.name, score };
  }
}

export class ScreeningRefused extends Error {
  constructor(readonly decision: Extract<ScreenDecision, { allowed: false }>) {
    super(decision.reason);
  }
}

export class ScreeningService {
  /** Decisions are cached briefly so a burst for one address costs one provider call. */
  private cache = new Map<string, { at: number; decision: ScreenDecision }>();

  constructor(
    readonly provider: ScreeningProvider,
    readonly signer: ScreeningSigner | undefined,
    /** `programId`: the Veiled deployment the attestations are for (bound in the message, §12 I-01). */
    private readonly opts: { ttlSec: number; cluster: number; programId: PublicKey; cacheMs?: number; now?: () => number },
  ) {}

  get enabled(): boolean {
    return !!this.signer;
  }

  private nowMs() {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  async decide(address: string): Promise<ScreenDecision> {
    const t = this.nowMs();
    const hit = this.cache.get(address);
    if (hit && t - hit.at < (this.opts.cacheMs ?? 60_000)) return hit.decision;
    const decision = await this.provider.check(address);
    this.cache.set(address, { at: t, decision });
    if (this.cache.size > 50_000) this.cache.clear();
    return decision;
  }

  /**
   * Screens `address`; returns a signed attestation or throws ScreeningRefused / ProviderUnavailable.
   * `maxTtlSec` is the program's `attestation_max_ttl`: the validity is kept 30 s under it so a validator clock
   * behind ours cannot push `expires_at - now` over the limit.
   */
  async attest(address: PublicKey, maxTtlSec?: number | null): Promise<Attestation> {
    if (!this.signer) throw new ProviderUnavailable('screening signer is not configured');
    const decision = await this.decide(address.toBase58());
    if (!decision.allowed) throw new ScreeningRefused(decision);
    const ttl = maxTtlSec && maxTtlSec > 0 ? Math.max(1, Math.min(this.opts.ttlSec, maxTtlSec - 30)) : this.opts.ttlSec;
    const expiresAt = Math.floor(this.nowMs() / 1000) + ttl;
    return attest(this.signer, this.opts.programId, address, expiresAt, this.opts.cluster);
  }
}
