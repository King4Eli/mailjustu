// Fixed-window brute-force throttle counting failed attempts per key.
// In-process: the app runs as a single replica (see compose.yaml).
interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(private now: () => number = Date.now) {}

  retryAfterSeconds(key: string, max: number): number {
    const bucket = this.buckets.get(key);
    const now = this.now();
    if (!bucket || bucket.resetAt <= now || bucket.count < max) return 0;
    return Math.ceil((bucket.resetAt - now) / 1000);
  }

  fail(key: string, windowMs: number) {
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now)
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
    else bucket.count += 1;
  }

  clear(key: string) {
    this.buckets.delete(key);
  }

  sweep() {
    const now = this.now();
    for (const [key, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(key);
  }
}
