import { describe, expect, it } from "vitest";
import { createRateLimiter, ipKey } from "./rate-limit.js";

describe("rate limits", () => {
  it("groups IPv6 addresses by /64 and keeps IPv4 addresses apart", () => {
    expect(ipKey("2001:db8:1:2::1")).toBe(ipKey("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
    expect(ipKey("2001:db8:1:2::1")).not.toBe(ipKey("2001:db8:1:3::1"));
    expect(ipKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(ipKey("192.0.2.1")).not.toBe(ipKey("192.0.2.2"));
    expect(ipKey("::1")).toBe("0:0:0:0::/64");
    expect(ipKey(undefined)).toBe("local");
  });

  it("resets after its window and never holds more keys than its cap", () => {
    let time = 0;
    const limiter = createRateLimiter({ maximum: 2, windowMs: 1_000, maxKeys: 3, now: () => time });
    expect([limiter.hit("a"), limiter.hit("a"), limiter.hit("a")]).toEqual([0, 0, 1_000]);
    for (const key of ["b", "c", "d"]) limiter.hit(key);
    expect(limiter.hit("a")).toBe(0);
    expect(limiter.hit("a")).toBe(0);
    expect(limiter.hit("a")).toBeGreaterThan(0);
    time = 1_000;
    expect(limiter.hit("a")).toBe(0);
  });
});
