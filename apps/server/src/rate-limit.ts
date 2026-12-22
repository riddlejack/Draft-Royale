import { isIPv6 } from "node:net";
import type { RequestHandler, Request } from "express";

/** One home connection owns a whole IPv6 /64, so counting single IPv6 addresses would limit nobody. */
export const ipKey = (ip: string | undefined): string => {
  const address = (ip ?? "").split("%")[0]!.toLowerCase();
  if (!isIPv6(address)) return address || "local";
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mapped) return mapped;
  const [head = "", tail] = address.split("::");
  // A dotted IPv4 ending fills two groups; its digits never reach the /64 prefix.
  const groups = (part: string) => part ? part.split(":").flatMap((group) => group.includes(".") ? ["0", "0"] : [group]) : [];
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${all.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
};

export interface RateLimiter {
  /** Counts one use. Returns the milliseconds to wait once the key is over its limit, otherwise 0. */
  hit(key: string): number;
}

export const createRateLimiter = (options: { maximum: number; windowMs: number; maxKeys?: number; now?: () => number }): RateLimiter => {
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 20_000;
  const buckets = new Map<string, { count: number; resetsAt: number }>();
  let sweepAt = 0;
  return {
    hit(key) {
      const timestamp = now();
      if (timestamp >= sweepAt) {
        for (const [candidate, bucket] of buckets) if (bucket.resetsAt <= timestamp) buckets.delete(candidate);
        sweepAt = timestamp + Math.min(options.windowMs, 60_000);
      }
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetsAt <= timestamp) {
        buckets.delete(key);
        while (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value as string);
        bucket = { count: 0, resetsAt: timestamp + options.windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      return bucket.count > options.maximum ? Math.max(1, bucket.resetsAt - timestamp) : 0;
    },
  };
};

/** Express guard over one limiter. Every returned key is counted; any key over its limit rejects the request. */
export const rateLimitBy = (limiter: RateLimiter, keysOf: (request: Request) => readonly string[], message: string): RequestHandler => (request, response, next) => {
  const waitMs = Math.max(0, ...keysOf(request).map((key) => limiter.hit(key)));
  if (waitMs > 0) {
    response.setHeader("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1_000))));
    response.status(429).json({ error: message, code: "RATE_LIMITED" });
    return;
  }
  next();
};
