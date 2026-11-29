/**
 * Lightweight in-memory sliding-window IP rate limiter.
 * Protects `/api/credits/redeem` and strictly throttles `/api/credits/recover`.
 */

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.hits.set(key, active);
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    active.push(now);
    this.hits.set(key, active);

    // Opportunistic cleanup to keep memory bounded
    if (this.hits.size > 5000) {
      for (const [k, list] of this.hits) {
        const kept = list.filter((ts) => ts > cutoff);
        if (kept.length === 0) this.hits.delete(k);
        else this.hits.set(k, kept);
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}
