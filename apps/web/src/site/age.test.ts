import { afterEach, describe, expect, it, vi } from "vitest";
import { isOldEnough, keepAge, readAge } from "./age";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the age question", () => {
  it("counts a birthday month as not reached yet", () => {
    const today = new Date(2026, 11, 26);
    expect(isOldEnough(2013, 11, today)).toBe(true);
    expect(isOldEnough(2013, 12, today)).toBe(false);
    expect(isOldEnough(2014, 1, today)).toBe(false);
    expect(isOldEnough(1990, 12, today)).toBe(true);
  });
  it("remembers a yes for good and a no for a day, and never a date", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } });
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 26) });
    expect(readAge()).toBeNull();
    keepAge(false);
    expect(readAge()).toBe("young");
    expect(Object.keys(JSON.parse(kept.get("draft-royale:age")!) as object)).toEqual(["ok", "at"]);
    vi.advanceTimersByTime(25 * 60 * 60_000);
    expect(readAge()).toBeNull();
    keepAge(true);
    vi.advanceTimersByTime(400 * 24 * 60 * 60_000);
    expect(readAge()).toBe("ok");
  });
});
