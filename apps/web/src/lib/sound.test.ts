import { afterEach, describe, expect, it, vi } from "vitest";

const load = async (saved: Record<string, string> = {}) => {
  vi.resetModules(); const store = new Map(Object.entries(saved));
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
  return import("./sound");
};
afterEach(() => vi.unstubAllGlobals());

describe("sound", () => {
  it("starts on, whatever the old setting said, and stays off once switched off", async () => {
    expect((await load()).soundOn()).toBe(true);
    expect((await load({ "draft-royale:sound": "false" })).soundOn()).toBe(true);
    expect((await load({ "draft-royale:sound": "true" })).soundOn()).toBe(true);
    expect((await load({ "draft-royale:sound-on": "false" })).soundOn()).toBe(false);
  });

  it("does nothing, quietly, where there is no audio or storage", async () => {
    vi.resetModules(); vi.stubGlobal("localStorage", { getItem() { throw new Error("blocked"); } });
    const { play, unlockSound, soundOn } = await import("./sound");
    expect(soundOn()).toBe(true); expect(() => { unlockSound(); play("pick")(); play("reels", { loop: true })(); }).not.toThrow();
  });
});
