/**
 * Per-instance sliding-window / token-bucket rate limiter.
 * Default matches Green-API parity: 50 requests/second per instance (HTTP 429 on overflow).
 */
interface Bucket {
  tokens: number;
  lastRefill: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private maxRps: number;

  constructor(maxRps: number) {
    this.maxRps = Math.max(1, maxRps);
  }

  consume(key: string): { allowed: boolean; retryAfterMs: number } {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.maxRps - 1, lastRefill: now };
      this.buckets.set(key, bucket);
      return { allowed: true, retryAfterMs: 0 };
    }

    const elapsedSec = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(this.maxRps, bucket.tokens + elapsedSec * this.maxRps);
    bucket.lastRefill = now;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, retryAfterMs: 0 };
    }
    const waitMs = Math.ceil(((1 - bucket.tokens) / this.maxRps) * 1000);
    return { allowed: false, retryAfterMs: Math.max(50, waitMs) };
  }
}
