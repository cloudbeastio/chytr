/**
 * Best-effort in-memory rate limiter for POST /api/v1/ingest (M5).
 *
 * PER-INSTANCE ONLY: state lives in this serverless instance's memory. There is no
 * shared store (no Upstash/KV), so N warm instances each allow their own budget and a
 * cold start resets it. That is still enough to stop one client hammering one warm
 * instance into a service-role RPC per request; it is not a global quota.
 *
 * Two budgets per client IP:
 *  - failed auth attempts (tight) — once spent, the IP is rejected BEFORE any token
 *    resolution until the window ends;
 *  - all requests (generous — hooks fire once per tool call).
 */
export type RateLimitOptions = {
  failLimit?: number;
  failWindowMs?: number;
  requestLimit?: number;
  requestWindowMs?: number;
  maxKeys?: number;
  now?: () => number;
};

type Bucket = { count: number; resetAt: number };

export type RateDecision = { ok: true } | { ok: false; retryAfterSec: number };

export class IngestRateLimiter {
  private readonly fails = new Map<string, Bucket>();
  private readonly requests = new Map<string, Bucket>();
  private readonly failLimit: number;
  private readonly failWindowMs: number;
  private readonly requestLimit: number;
  private readonly requestWindowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(opts: RateLimitOptions = {}) {
    this.failLimit = opts.failLimit ?? 10;
    this.failWindowMs = opts.failWindowMs ?? 5 * 60_000;
    this.requestLimit = opts.requestLimit ?? 1200;
    this.requestWindowMs = opts.requestWindowMs ?? 60_000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  private live(map: Map<string, Bucket>, key: string): Bucket | null {
    const b = map.get(key);
    if (!b) return null;
    if (b.resetAt <= this.now()) {
      map.delete(key);
      return null;
    }
    return b;
  }

  private bump(map: Map<string, Bucket>, key: string, windowMs: number): Bucket {
    let b = this.live(map, key);
    if (!b) {
      if (map.size >= this.maxKeys) this.prune(map);
      b = { count: 0, resetAt: this.now() + windowMs };
      map.set(key, b);
    }
    b.count += 1;
    return b;
  }

  /** Drop expired buckets; if still full, drop the oldest-inserted quarter. */
  private prune(map: Map<string, Bucket>): void {
    const t = this.now();
    for (const [k, b] of map) if (b.resetAt <= t) map.delete(k);
    if (map.size < this.maxKeys) return;
    let drop = Math.ceil(this.maxKeys / 4);
    for (const k of map.keys()) {
      if (drop-- <= 0) break;
      map.delete(k);
    }
  }

  private retry(b: Bucket): number {
    return Math.max(1, Math.ceil((b.resetAt - this.now()) / 1000));
  }

  /** Call first, before any auth work. Counts the request. */
  check(key: string): RateDecision {
    const f = this.live(this.fails, key);
    if (f && f.count >= this.failLimit) return { ok: false, retryAfterSec: this.retry(f) };
    const r = this.bump(this.requests, key, this.requestWindowMs);
    if (r.count > this.requestLimit) return { ok: false, retryAfterSec: this.retry(r) };
    return { ok: true };
  }

  /** Record one failed auth attempt for this client. */
  recordFailure(key: string): void {
    this.bump(this.fails, key, this.failWindowMs);
  }
}

/**
 * Client IP for limiting. On Vercel the platform sets these headers itself (a client
 * cannot override them); elsewhere this is only as trustworthy as the proxy in front.
 */
export function clientIpFrom(headers: Headers): string {
  const first = (v: string | null) => (v ?? "").split(",")[0].trim();
  return (
    first(headers.get("x-vercel-forwarded-for")) ||
    first(headers.get("x-real-ip")) ||
    first(headers.get("x-forwarded-for")) ||
    "unknown"
  ).slice(0, 64);
}
