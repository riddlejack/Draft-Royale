import { readFile } from "node:fs/promises";
import { normalizeTag } from "@draft-royale/ledger";
import { parseDeckKey } from "@draft-royale/shared";
import type { PageDeps } from "./pages.js";
import { Renderer } from "./renderer.js";

/** What one image shows. `draw` gives null when there is nothing to show, and the home image takes its place. */
export interface ShareImage { key: string; ttlMs: number; draw: () => Promise<string | null> }
export interface Drawn { image: Buffer; /** Seconds others may keep it. */ maxAge: number }
const MINUTES = 60_000;
const bare = (tag: string) => tag.replace(/^#/, "");

/** Works out the image for a path below /og without its ending. */
export function imageFor(path: string, deps: PageDeps): ShareImage | null {
  const [kind, first, second, ...rest] = path.split("/").filter(Boolean); const { site, scenes, drafts } = deps;
  if (rest.length || !kind) return null;
  if (kind === "roulette" && !first) return { key: "roulette", ttlMs: 60 * MINUTES, draw: async () => scenes.roulette() };
  if (kind === "draft" && !first) return { key: "invite", ttlMs: 60 * MINUTES, draw: async () => scenes.draft(null) };
  if (!first) return null;
  if (kind === "p" && !second) {
    const tag = normalizeTag(first);
    return !tag ? null : { key: `p/${bare(tag)}`, ttlMs: 10 * MINUTES, draw: async () => deps.mayLookUp(tag) ? scenes.player(await current(() => site.player(tag), () => site.settle([tag]))) : null };
  }
  if (kind === "vs" && second) {
    const [a, b] = [normalizeTag(first), normalizeTag(second)];
    return a && b && a !== b ? { key: `vs/${bare(a)}/${bare(b)}`, ttlMs: 10 * MINUTES, draw: async () => deps.mayLookUp(a, true) && deps.mayLookUp(b, true) ? scenes.versus(await current(() => site.versus(a, b), () => site.settle([a, b], true))) : null } : null;
  }
  if (second) return null;
  if (kind === "deck" && parseDeckKey(first)) return { key: `deck/${first}`, ttlMs: 10 * MINUTES, draw: async () => scenes.deck(await site.deck(first)) };
  if (kind === "decks" && /^[\w-]{1,60}$/.test(first)) return { key: `decks/${first}`, ttlMs: 10 * MINUTES, draw: async () => { const { shelf, decks } = await site.shelf(first); return decks.length ? scenes.shelf(shelf, decks) : null; } };
  if (kind === "draft") {
    // The room's own time is part of the key: a rematch reuses the room, and its picks must stay hidden until it ends.
    const result = drafts.result(first);
    return result && { key: `draft/${first.toLowerCase()}/${result.at}`, ttlMs: 10 * MINUTES, draw: async () => scenes.draft(result) };
  }
  return null;
}

/** An image is kept for a while, so it waits a little for the newest numbers. */
async function current<T extends { stale?: true }>(read: () => Promise<T>, settle: () => Promise<void>): Promise<T> {
  const found = await read();
  if (!found.stale) return found;
  await within(settle(), 2500).catch(() => undefined);
  return read();
}

export interface ImagesOptions {
  renderer?: Pick<Renderer, "render" | "close">; now?: () => number; maxImages?: number; dataMs?: number;
  /** The longest anyone waits for an image. It is still finished, and there for the next one who asks. */ waitMs?: number;
  /** A picture file for when nothing can be drawn at all. */ spare?: string;
}
const HOME_MS = 10 * MINUTES;
/**
 * Finished images, most recently used last. Two requests for the same image share one drawing. Whatever goes wrong there is a
 * picture: an older copy, the home image or the spare file, all for one minute only.
 */
export class Images {
  private readonly kept = new Map<string, { image: Buffer; until: number }>(); private readonly busy = new Map<string, Promise<Drawn>>();
  private readonly renderer: Pick<Renderer, "render" | "close">; private readonly now: () => number;
  private homeImage: { image: Buffer; until: number } | null = null; private homeBusy: Promise<Drawn> | null = null;
  constructor(private readonly home: () => Promise<string>, private readonly options: ImagesOptions = {}) { this.renderer = options.renderer ?? new Renderer({ format: "jpeg" }); this.now = options.now ?? Date.now; }
  has(key: string) { return (this.kept.get(key)?.until ?? 0) > this.now(); }
  /** Without an image to draw it gives the home image. */
  async get(image: ShareImage | null): Promise<Drawn> {
    if (!image) return { ...await this.fallback(), maxAge: 60 };
    const old = this.kept.get(image.key);
    try { return await within(this.drawn(image), this.options.waitMs ?? 5000); } catch { return old ? { image: old.image, maxAge: 60 } : { ...await this.fallback(), maxAge: 60 }; }
  }
  /** The home image, redrawn now and then. An old one is served while a new one is drawn. */
  async fallback(): Promise<Drawn> {
    const have = this.homeImage;
    if (have && have.until > this.now()) return { image: have.image, maxAge: 600 };
    const work = this.homeBusy ??= (async () => {
      const image = await this.renderer.render(await this.home(), true);
      this.homeImage = { image, until: this.now() + HOME_MS };
      return { image, maxAge: 600 };
    })().finally(() => { this.homeBusy = null; });
    if (have) { work.catch(() => undefined); return { image: have.image, maxAge: 60 }; }
    try { return await within(work, this.options.waitMs ?? 5000); } catch (error) {
      if (!this.options.spare) throw error;
      return { image: await readFile(this.options.spare), maxAge: 60 };
    }
  }
  private drawn(image: ShareImage): Promise<Drawn> {
    const kept = this.kept.get(image.key);
    if (kept && kept.until > this.now()) { this.kept.delete(image.key); this.kept.set(image.key, kept); return Promise.resolve({ image: kept.image, maxAge: 600 }); }
    const busy = this.busy.get(image.key);
    if (busy) return busy;
    const work = (async () => {
      const svg = await within(image.draw(), this.options.dataMs ?? 8000);
      if (!svg) throw new Error("Nothing to draw");
      const picture = await this.renderer.render(svg);
      this.kept.delete(image.key); this.kept.set(image.key, { image: picture, until: this.now() + image.ttlMs });
      while (this.kept.size > (this.options.maxImages ?? 200)) this.kept.delete(this.kept.keys().next().value!);
      return { image: picture, maxAge: 600 };
    })().finally(() => this.busy.delete(image.key));
    this.busy.set(image.key, work);
    return work;
  }
  close() { this.renderer.close(); this.kept.clear(); }
}

export function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Took too long")), ms); })]).finally(() => clearTimeout(timer));
}
