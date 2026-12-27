/**
 * Per-instance / per-IP token-bucket rate limiter.
 * Plus BruteForceGuard for failed login / partner auth lockouts.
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
    // Periodically prune stale buckets to keep memory flat on Render Free
    if (this.buckets.size > 2000) {
      for (const [k, b] of this.buckets) {
        if (now - b.lastRefill > 60_000) this.buckets.delete(k);
      }
    }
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

interface FailureRecord {
  count: number;
  firstAt: number;
  lockedUntil: number;
}

export class BruteForceGuard {
  private records = new Map<string, FailureRecord>();
  private maxAttempts: number;
  private windowMs: number;
  private lockMs: number;

  constructor(maxAttempts = 5, windowMs = 5 * 60_000, lockMs = 5 * 60_000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.lockMs = lockMs;
  }

  check(key: string): { blocked: boolean; retryAfterSec: number } {
    const now = Date.now();
    const rec = this.records.get(key);
    if (!rec) return { blocked: false, retryAfterSec: 0 };
    if (rec.lockedUntil > now) {
      return { blocked: true, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
    }
    if (now - rec.firstAt > this.windowMs) {
      this.records.delete(key);
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  recordFailure(key: string): { locked: boolean; retryAfterSec: number } {
    const now = Date.now();
    // Prune expired IP records under distributed spray to keep memory flat on Render Free
    if (this.records.size > 1000) {
      for (const [k, r] of this.records) {
        if (r.lockedUntil <= now && now - r.firstAt > this.windowMs) {
          this.records.delete(k);
        }
      }
      if (this.records.size > 5000) this.records.clear();
    }
    let rec = this.records.get(key);
    if (!rec || now - rec.firstAt > this.windowMs) {
      rec = { count: 1, firstAt: now, lockedUntil: 0 };
    } else {
      rec.count += 1;
    }
    if (rec.count >= this.maxAttempts) {
      rec.lockedUntil = now + this.lockMs;
      this.records.set(key, rec);
      return { locked: true, retryAfterSec: Math.ceil(this.lockMs / 1000) };
    }
    this.records.set(key, rec);
    return { locked: false, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.records.delete(key);
  }
}
