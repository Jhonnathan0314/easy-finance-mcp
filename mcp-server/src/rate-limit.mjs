export class RateLimiter {
  constructor(limit, clock = () => Date.now()) { this.limit = limit; this.clock = clock; this.clockNow = clock; this.buckets = new Map(); }
  allow(key) {
    const now = this.clockNow();
    const current = this.buckets.get(key);
    if (!current || now - current.startedAt >= 60_000) { this.buckets.set(key, { startedAt: now, count: 1 }); return true; }
    if (current.count >= this.limit) return false;
    current.count += 1;
    return true;
  }
}
