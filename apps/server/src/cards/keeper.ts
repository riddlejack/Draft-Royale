import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArenaCard, ArenaCatalogResponse } from "@draft-royale/shared";
import { ART_PREFIX, cardAssetExists, saveArt, withDrawing, writeWhole, type Draw } from "./art.js";

/** One card as GET /cards lists it. */
export interface ApiCardEntry { id: number; name: string; rarity: string; elixirCost?: number; maxEvolutionLevel?: number; iconUrls?: { medium?: string; evolutionMedium?: string; heroMedium?: string } }
export interface CardKeeperOptions {
  /** The catalog that came with this release. Nothing from the API ever changes or removes what is in it. */
  bundled: ArenaCatalogResponse;
  root: string;
  /** Writable folder for downloaded pictures and the list of cards found since the release. */
  folder: string;
  /** Null without a token: the bundled catalog and earlier finds are used as they are. */
  api: { get<T>(path: string): Promise<T> } | null;
  fetcher?: typeof fetch;
  now?: () => number;
  drawing?: <T>(work: (draw: Draw) => Promise<T>) => Promise<T>;
  log?: (message: string) => void;
  /** Time between looks, and between tries while something is still missing. */
  everyMs?: number; retryMs?: number;
}
type FormKey = "evolution" | "hero";
interface Found { key: string; id: number; name: string; elixir: number; rarity: string; kind: ArenaCard["kind"]; forms: FormKey[]; /** The release already has the card and only these forms are new. */ known: boolean }

const KINDS: Record<number, ArenaCard["kind"]> = { 26: "troop", 27: "building", 28: "spell" };
const RARITIES = new Set(["common", "rare", "epic", "legendary", "champion"]);
const DAY = 86_400_000;
const slug = (name: string) => name.toLowerCase().replace(/p\.?e\.?k\.?k\.?a\.?/g, "pekka").normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const plainName = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’!&-]*$/u.test(value);
const fileOf = (key: string, form: FormKey | null) => `${key}${form === "evolution" ? "-ev1" : form === "hero" ? "-hero" : ""}`;
const formOf = (card: { key: string; name: string }, form: FormKey): ArenaCard["forms"][number] => ({ key: form, label: form === "evolution" ? `${card.name} Evolution` : `Hero ${card.name}`, asset: `${ART_PREFIX}${fileOf(card.key, form)}.png` });

/** Checks one entry of the API's list. Anything out of the ordinary is left out rather than guessed at. */
function readEntry(value: unknown): Omit<Found, "key" | "known"> & { icons: NonNullable<ApiCardEntry["iconUrls"]> } | null {
  if (!value || typeof value !== "object") return null;
  const card = value as Partial<ApiCardEntry>; const kind = KINDS[Math.floor((card.id ?? 0) / 1_000_000)];
  if (!Number.isSafeInteger(card.id) || !kind || !plainName(card.name) || !RARITIES.has(card.rarity!)) return null;
  const mask = card.maxEvolutionLevel ?? 0;
  if (!Number.isInteger(mask) || mask < 0 || mask > 3) return null;
  const elixir = card.elixirCost ?? -1;
  return { id: card.id!, name: card.name, elixir, rarity: card.rarity!, kind, forms: [...(mask & 1 ? ["evolution" as const] : []), ...(mask & 2 && card.rarity !== "champion" ? ["hero" as const] : [])], icons: card.iconUrls && typeof card.iconUrls === "object" ? card.iconUrls : {} };
}
const validElixir = (value: number) => Number.isInteger(value) && value >= 0 && value <= 10;

/** Adds cards and forms the game has released since this copy of the site was built, each once its picture is here. */
export class CardKeeper {
  readonly art: string;
  private found: Found[] = []; private merged: ArenaCatalogResponse; private updatedAt = 0;
  private timer: NodeJS.Timeout | null = null; private running: Promise<boolean> | null = null; private closed = false;
  private readonly listeners: ((catalog: ArenaCatalogResponse) => void)[] = []; private readonly complaints = new Set<string>();
  private readonly byId: Map<number, ArenaCard>;
  constructor(private readonly options: CardKeeperOptions) {
    this.art = path.join(options.folder, "art"); this.byId = new Map(options.bundled.cards.map((card) => [card.id, card]));
    this.load(); this.merged = this.merge();
  }
  get catalog() { return this.merged; }
  onChange(listener: (catalog: ArenaCatalogResponse) => void) { this.listeners.push(listener); }

  /** Looks now, then daily, and sooner after a look that could not finish. Never holds up the server. */
  start() {
    if (!this.options.api || this.closed) return;
    const next = (complete: boolean) => {
      if (this.closed) return;
      this.timer = setTimeout(() => void this.refresh().then(next), complete ? this.options.everyMs ?? DAY : this.options.retryMs ?? DAY / 24); this.timer.unref();
    };
    void this.refresh().then(next);
  }
  close() { this.closed = true; if (this.timer) clearTimeout(this.timer); }

  /** True when everything the game lists is in the catalog. Never throws. */
  refresh(): Promise<boolean> {
    return this.running ??= this.look().catch((error: unknown) => { this.say(`card list not read: ${error instanceof Error ? error.message : "unknown error"}`); return false; }).finally(() => { this.running = null; });
  }

  private async look(): Promise<boolean> {
    if (!this.options.api) return true;
    const answer = await this.options.api.get<{ items?: unknown }>("/cards");
    const entries = new Map((Array.isArray(answer?.items) ? answer.items : []).flatMap((item) => { const entry = readEntry(item); return entry ? [[entry.id, entry] as const] : []; }));
    // Half a list is a broken answer, and a broken answer says nothing about new cards.
    const recognised = [...entries.values()].filter((entry) => this.byId.has(entry.id)).length;
    if (recognised < this.options.bundled.cards.length * 0.9) throw new Error(`only ${recognised} of ${this.options.bundled.cards.length} cards were in it`);
    const missing = [...entries.values()].flatMap((entry) => {
      const have = this.merged.cards.find((card) => card.id === entry.id);
      const forms = entry.forms.filter((form) => !have?.forms.some((known) => known.key === form));
      return !have || forms.length ? [{ entry, have, forms }] : [];
    });
    if (!missing.length) return true;
    let complete = true; const added: string[] = [];
    await (this.options.drawing ?? withDrawing)(async (draw) => {
      for (const { entry, have, forms } of missing) {
        if (!have && !validElixir(entry.elixir)) { complete = false; this.say(`${entry.name} has no usable elixir cost`); continue; }
        const card = have ?? { key: this.keyFor(entry), name: entry.name };
        const fetchArt = async (form: FormKey | null) => {
          const name = fileOf(card.key, form); const url = form === "evolution" ? entry.icons.evolutionMedium : form === "hero" ? entry.icons.heroMedium : entry.icons.medium;
          try {
            if (!cardAssetExists(this.options.root, this.art, `${ART_PREFIX}${name}.png`)) await saveArt(url, name, this.art, draw, this.options.fetcher ?? fetch);
            return true;
          } catch (error) { complete = false; this.say(`${name}: ${error instanceof Error ? error.message : "picture failed"}`); return false; }
        };
        if (!have && !await fetchArt(null)) continue;
        const ready: FormKey[] = [];
        for (const form of forms) if (await fetchArt(form)) ready.push(form);
        if (have && !ready.length) continue;
        const earlier = this.found.find((item) => item.id === entry.id);
        if (earlier) earlier.forms.push(...ready);
        else this.found.push({ key: card.key, id: entry.id, name: card.name, elixir: Math.max(0, entry.elixir), rarity: entry.rarity, kind: entry.kind, forms: ready, known: Boolean(have) });
        added.push([...(have ? [] : [card.name]), ...ready.map((form) => `${card.name} ${form}`)].join(", "));
      }
    });
    if (!added.length || this.closed) return complete;
    this.updatedAt = (this.options.now ?? Date.now)(); this.merged = this.merge();
    // Cards are usable even when the list cannot be written; the next start then finds them again.
    await writeWhole(path.join(this.options.folder, "cards.json"), `${JSON.stringify({ version: 1, updatedAt: this.updatedAt, cards: this.found }, null, 1)}\n`).catch((error: unknown) => this.say(`card list not saved: ${error instanceof Error ? error.message : "unknown error"}`));
    console.log(`Cards added: ${added.join("; ")}`);
    for (const listener of this.listeners) listener(this.merged);
    return complete;
  }

  /** Earlier finds, each checked again. A damaged file only means looking the cards up once more. */
  private load() {
    const file = path.join(this.options.folder, "cards.json");
    if (!existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { updatedAt?: unknown; cards?: unknown };
      if (!Array.isArray(saved.cards)) throw new Error("no card list");
      this.updatedAt = Number.isFinite(saved.updatedAt) ? Number(saved.updatedAt) : 0;
      const has = (key: string, form: FormKey | null) => cardAssetExists(this.options.root, this.art, `${ART_PREFIX}${fileOf(key, form)}.png`);
      const taken = new Set(this.options.bundled.cards.map((card) => card.key));
      for (const item of saved.cards as Partial<Found>[]) {
        const entry = readEntry({ ...item, elixirCost: item?.elixir }); const bundled = entry && this.byId.get(entry.id);
        const key = bundled?.key ?? item?.key;
        if (!entry || typeof key !== "string" || !/^[a-z0-9-]{1,60}$/.test(key) || this.found.some((other) => other.id === entry.id)) continue;
        if (!bundled && (taken.has(key) || !validElixir(entry.elixir) || !has(key, null))) continue;
        taken.add(key);
        const forms = (["evolution", "hero"] as const).filter((form) => Array.isArray(item.forms) && item.forms.includes(form) && !bundled?.forms.some((known) => known.key === form) && has(key, form));
        if (!bundled || forms.length) this.found.push({ key, id: entry.id, name: entry.name, elixir: entry.elixir, rarity: entry.rarity, kind: entry.kind, forms, known: Boolean(bundled) });
      }
    } catch (error) { this.found = []; this.say(`saved card list not read: ${error instanceof Error ? error.message : "unknown error"}`); }
  }

  private merge(): ArenaCatalogResponse {
    const { bundled } = this.options;
    if (!this.found.length) return bundled;
    const extra = new Map(this.found.map((item) => [item.id, item]));
    const cards = [
      ...bundled.cards.map((card): ArenaCard => { const item = extra.get(card.id); return item ? { ...card, forms: [...card.forms, ...item.forms.map((form) => formOf(card, form))] } : card; }),
      ...this.found.filter((item) => !item.known).map((item): ArenaCard => ({
        key: item.key, id: item.id, name: item.name, elixir: item.elixir, rarity: item.rarity, kind: item.kind, families: [],
        forms: [{ key: item.rarity === "champion" ? "champion" : "base", label: item.name, asset: `${ART_PREFIX}${item.key}.png` }, ...item.forms.map((form) => formOf(item, form))],
      })),
    ].sort((a, b) => a.id - b.id);
    const mark = createHash("sha256").update(JSON.stringify([...this.found].sort((a, b) => a.id - b.id).map((item) => [item.id, [...item.forms].sort()]))).digest("hex").slice(0, 6);
    return { version: `${bundled.version}+${mark}`, updatedAt: this.updatedAt ? new Date(this.updatedAt).toISOString() : bundled.updatedAt, cards };
  }

  /** A key no other card has and whose picture names are free. */
  private keyFor(entry: { id: number; name: string }): string {
    const key = slug(entry.name); const { cards } = this.merged;
    const used = new Set(cards.flatMap((card) => [card.key, ...card.forms.map((form) => form.asset.slice(ART_PREFIX.length).replace(/\.\w+$/, ""))]));
    return key && ![key, fileOf(key, "evolution"), fileOf(key, "hero")].some((name) => used.has(name)) ? key : `${key || "card"}-${entry.id}`;
  }
  /** Each problem is logged once, not at every try. */
  private say(message: string) { if (this.complaints.has(message)) return; this.complaints.add(message); (this.options.log ?? ((text) => console.warn(`Cards: ${text}`)))(message); }
}
