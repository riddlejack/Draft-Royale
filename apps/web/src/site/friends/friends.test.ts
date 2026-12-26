import { describe, expect, it, vi } from "vitest";
import type { SocialFriend, SocialPresence } from "@draft-royale/shared";
import { readEvents } from "../../arena/stream";
import { parseFriendLink } from "./link";

vi.stubGlobal("window", globalThis); vi.stubGlobal("document", { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined });
const { byPresence, doing, onDoing, setScreen } = await import("./store");
const friend = (id: string, presence: SocialPresence, seenAt: number | null = null): SocialFriend => ({ id, displayName: id, since: 0, presence, seenAt });

describe("friends", () => {
  it("puts whoever is calling first, then whoever can play, then whoever was here last", () => {
    const friends = [friend("gone", "offline"), friend("earlier", "offline", 10), friend("later", "offline", 20), friend("busy", "drafting"), friend("away", "away"), friend("Zed", "online"), friend("amy", "online")];
    expect(byPresence(friends, new Set(["earlier"])).map(({ id }) => id)).toEqual(["earlier", "amy", "Zed", "busy", "away", "later", "gone"]);
  });
  it("tells friends about a draft once when it starts and once when it ends", () => {
    const heard: string[] = []; const stop = onDoing(() => heard.push(doing()));
    setScreen(true, false); setScreen(true, true); setScreen(true, true); setScreen(false, false); stop(); setScreen(true, true);
    expect(heard).toEqual(["drafting", "online"]);
  });
  it("reads a friend link however it was pasted", () => {
    const token = "a".repeat(43);
    for (const text of [`https://draft-royale.com/draft#friend=${token}`, ` ${token} `, `#friend=${token}`]) expect(parseFriendLink(text)).toBe(token);
    expect(parseFriendLink("hello")).toBe(""); expect(parseFriendLink("https://draft-royale.com/draft/ABCD")).toBe("");
  });
});

describe("a live connection", () => {
  it("puts messages back together wherever the network cut them", async () => {
    const text = "event: social\ndata: {\"name\":\"Zoë\"}\n\n: heartbeat\n\nevent: social\r\ndata: 2\r\n\r\n"; const bytes = new TextEncoder().encode(text);
    for (const size of [1, 7, 500]) {
      const body = new ReadableStream<Uint8Array>({ start(to) { for (let at = 0; at < bytes.length; at += size) to.enqueue(bytes.slice(at, at + size)); to.close(); } });
      const got: string[] = []; await readEvents(new Response(body), (data) => got.push(data)); expect(got).toEqual(["{\"name\":\"Zoë\"}", "2"]);
    }
    await expect(readEvents(new Response("", { status: 401 }), () => undefined)).rejects.toThrow();
  });
});
