import type { ArenaCard, DeckPage, DeckShelf, PlayerPage, SiteCard, SiteDeck, SiteHome, Tally, VersusPage } from "@draft-royale/shared";
import { BLUE, card, cardGrid, cardHeight, elixir, frame, glow, GOLD, label, rays, RED, sky, text, tiles, WIN, type CardArt } from "./draw.js";
import { DISPLAY, measure } from "./text.js";

export interface DraftResult { players: { name: string; cards: { key: string; form: string }[]; elixir: number | null }[]; shared: boolean; mode: string; /** The friendly battle it was drafted for. */ battle: string; at: number }
const count = (value: number) => value.toLocaleString("en-US");
const games = (value: number) => `${count(value)} ${value === 1 ? "game" : "games"}`;
const battles = (value: number) => `${count(value)} ${value === 1 ? "battle" : "battles"}`;
export const percent = (rate: number) => `${Math.round(rate * 100)}%`;
export const score = (tally: Pick<Tally, "wins" | "losses">) => `${tally.wins}-${tally.losses}`;

/** The card that decides the headline: the one that beats this player, or failing that the one they beat. */
export function headline(page: PlayerPage) {
  const nemesis = page.nemeses.find((entry) => entry.tally.losses > entry.tally.wins); const victim = page.victims.find((entry) => entry.tally.wins > entry.tally.losses);
  return nemesis ? { ...nemesis, owned: true } : victim ? { ...victim, owned: false } : null;
}

export class Scenes {
  private byId!: Map<number, ArenaCard>; private byKey!: Map<string, ArenaCard>;
  constructor(catalog: readonly ArenaCard[], private readonly hasArt: (file: string) => boolean, private readonly now: () => number = Date.now) { this.setCatalog(catalog); }
  setCatalog(catalog: readonly ArenaCard[]) { this.byId = new Map(catalog.map((entry) => [entry.id, entry])); this.byKey = new Map(catalog.map((entry) => [entry.key, entry])); }
  name(source: SiteCard) { const found = this.byId.get(source.id); return !found ? "Card" : source.form === "evolution" ? `Evo ${found.name}` : source.form === "hero" ? `Hero ${found.name}` : found.name; }
  private picture(found: ArenaCard | undefined, form: string): string {
    const asset = (found?.forms.find((entry) => entry.key === form) ?? found?.forms[0])?.asset.match(/([\w-]+)\.\w+$/)?.[1];
    return asset && this.hasArt(`cards/${asset}.png`) ? `cards/${asset}.png` : "cards/_invalid.png";
  }
  private art = (source: SiteCard): CardArt => ({ art: this.picture(this.byId.get(source.id), source.form) });
  private key = (key: string, form = "base"): CardArt => ({ art: this.picture(this.byKey.get(key), form) });

  home(data: SiteHome | null): string {
    const left = [this.key("hog-rider", "evolution"), this.key("mega-knight"), this.key("knight", "hero")]; const right = [this.key("pekka"), this.key("musketeer", "evolution"), this.key("skeleton-king", "champion")];
    const hand = left.map((item, i) => card(item, 16 + i * 84, 186 - i * 46 + (i === 2 ? 30 : 0), 218, { turn: -17 + i * 8.5 })).join("") + [...right].reverse().map((item, i) => card(item, 966 - i * 84, 186 - i * 46 + (i === 2 ? 30 : 0), 218, { turn: 17 - i * 8.5 })).join("");
    const body = `${sky}${rays(600, 290, "#8fd0ff", 0.34, 16)}${tiles}${hand}${glow("mid", 600, 300, 330, "#0b2548", 0.6)}`
      + text("Draft", { x: 600, y: 276, size: 142, max: 700, anchor: "middle" }).svg + text("Royale", { x: 600, y: 412, size: 142, max: 700, anchor: "middle", fill: GOLD }).svg;
    return frame(body, { note: data?.battles ? battles(data.battles) : undefined, at: this.now() });
  }

  player(page: PlayerPage): string {
    const { player, overall } = page; const lead = headline(page); const best = page.bestDecks[0]; const tone = lead ? (lead.owned ? RED : WIN) : BLUE;
    const hero = lead?.card ?? page.decks[0]?.deck.cards[0] ?? best?.cards[0] ?? player.currentDeck[0];
    const parts = [sky, rays(985, 290, tone, 0.5), glow("back", 985, 290, 380, tone, 0.4), tiles];
    if (hero) parts.push(card(this.art(hero), 822, 48, 326, { turn: 5 }));
    parts.push(text(player.name, { x: 46, y: 92, size: 62, min: 34, max: 740 }).svg);
    const facts = [player.clan, `${count(player.trophies)} trophies`, lead && overall.games ? score(overall) : null].filter(Boolean).join("  ·  ");
    parts.push(label(facts, { x: 48, y: 134, size: 26, min: 20, max: 740 }).svg);
    const big = (value: string, note: string, y: number, size: number, fill?: string) => { const drawn = text(value, { x: 44, y, size, max: 640, fill }); return drawn.svg + label(note, { x: 44 + drawn.width + 24, y: y - 6, size: 30, max: 260 }).svg; };
    if (lead) parts.push(text(lead.owned ? "Owned by" : "Owns", { x: 46, y: 202, size: 38, max: 700, fill: tone }).svg, text(this.name(lead.card), { x: 46, y: 274, size: 76, min: 40, max: 750 }).svg, big(score(lead.tally), games(lead.tally.games), 400, 132, tone));
    else parts.push(big(overall.games ? score(overall) : count(player.lifetime.wins), overall.games ? battles(overall.games) : "wins", 344, 160));
    if (best) {
      const levels = new Map(player.cards.map((entry) => [entry.id, entry.level]));
      parts.push(label(`Best deck: ${best.name}`, { x: 48, y: 450, size: 24, max: 700, fill: "#fff" }).svg, cardGrid(best.cards.map((entry) => ({ ...this.art(entry), level: levels.get(entry.id) ?? null })), 46, 460, 72, { columns: 8, gap: 12 }));
    }
    return frame(parts.join(""), { note: overall.games ? battles(overall.games) : undefined, at: this.now() });
  }

  versus(page: VersusPage): string {
    const { tally, a, b } = page; const played = tally.games > 0;
    const parts = [`<defs><linearGradient id="blueside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f7fe0"/><stop offset="1" stop-color="#0f2f66"/></linearGradient><linearGradient id="redside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e04a55"/><stop offset="1" stop-color="#5e1226"/></linearGradient></defs><rect width="1200" height="630" fill="url(#redside)"/><path d="M0 0H650L550 630H0Z" fill="url(#blueside)"/><path d="M644 0H656L556 630H544Z" fill="#fff" opacity=".9"/>`, tiles, glow("dark", 600, played ? 250 : 340, 460, "#050d1a", 0.62)];
    parts.push(text(a.name, { x: 40, y: 88, size: 56, min: 30, max: 520 }).svg, text(b.name, { x: 1160, y: 88, size: 56, min: 30, max: 520, anchor: "end" }).svg);
    if (a.clan) parts.push(label(a.clan, { x: 42, y: 126, size: 24, max: 480, fill: "#dcebff" }).svg);
    if (b.clan) parts.push(label(b.clan, { x: 1158, y: 126, size: 24, max: 480, anchor: "end", fill: "#ffe1e4" }).svg);
    if (played) {
      const size = Math.min(230, 900 / Math.max(3.2, measure(`${tally.wins}-${tally.losses}`, 1)));
      const dash = measure("-", size); const half = dash / 2 + size * 0.06;
      parts.push(text(String(tally.wins), { x: 600 - half, y: 316, size, max: 520, anchor: "end", fill: tally.wins > tally.losses ? GOLD : "#fff" }).svg, text("-", { x: 600, y: 316, size, max: 200, anchor: "middle" }).svg, text(String(tally.losses), { x: 600 + half, y: 316, size, max: 520, fill: tally.losses > tally.wins ? GOLD : "#fff" }).svg);
    } else parts.push(text("VS", { x: 600, y: 424, size: 250, max: 700, anchor: "middle", fill: GOLD }).svg);
    const decks = [page.aDecks[0], page.bDecks[0]]; const width = 82; const span = width * 4 + 7 * 3;
    if (decks[0]) parts.push(cardGrid(decks[0].deck.cards.map(this.art), 40, 334, width, { gap: 7, rowGap: 2 }));
    if (decks[1]) parts.push(cardGrid(decks[1].deck.cards.map(this.art), 1160 - span, 334, width, { gap: 7, rowGap: 2 }));
    if (played) {
      const last = page.battles.slice(0, 10).reverse(); const gap = 38; const from = 600 - (last.length - 1) * gap / 2;
      const run = Math.abs(page.streak); const holder = page.streak > 0 ? a.name : b.name; const y = run > 1 ? 398 : 452;
      if (run > 1) parts.push(`<rect x="398" y="352" width="404" height="200" rx="26" fill="#050d1a" opacity=".78"/>`, text(holder, { x: 600, y: 474, size: 36, min: 22, max: 370, anchor: "middle" }).svg, text(`${run} in a row`, { x: 600, y: 524, size: 36, max: 370, anchor: "middle", fill: page.streak > 0 ? "#8fcaff" : "#ff9a9a" }).svg);
      else parts.push(`<rect x="${from - 34}" y="${y - 27}" width="${(last.length - 1) * gap + 68}" height="54" rx="27" fill="#050d1a" opacity=".78"/>`);
      parts.push(...last.map((battle, i) => `<circle cx="${from + i * gap}" cy="${y}" r="${i === last.length - 1 ? 14 : 12.5}" fill="${battle.result === "win" ? BLUE : battle.result === "loss" ? RED : "#b9c6d6"}"${i === last.length - 1 ? ' stroke="#fff" stroke-width="4"' : ""}/>`));
    }
    return frame(parts.join(""), { note: played ? battles(tally.games) : undefined, at: this.now() });
  }

  deck(page: DeckPage): string {
    const { deck } = page; const cards = deck.cards.map(this.art); const width = 176;
    const parts = [sky, rays(800, 290, "#8fd0ff", 0.34, 16), glow("back", 800, 290, 480, "#5fb4ff", 0.25), tiles, cardGrid(cards, 420, 26, width, { gap: 12, rowGap: 12 })];
    const size = [76, 66, 56, 48].find((candidate) => { const lines = wrap(deck.name, candidate, 356); return lines.length <= 3 && lines.every((line) => measure(line, candidate) <= 356); }) ?? 42;
    let y = 34 + size;
    for (const line of wrap(deck.name, size, 356)) { parts.push(text(line, { x: 38, y, size, min: 26, max: 356 }).svg); y += size * 1.14; }
    parts.push(elixir(deck.elixir.toFixed(1), 40, y - size + 62, 56).svg);
    if (deck.stat) parts.push(text(percent(deck.stat.winRate), { x: 38, y: 494, size: 108, max: 350, fill: deck.stat.winRate >= 0.5 ? WIN : "#fff" }).svg, label(`win rate, ${games(deck.stat.games)}`, { x: 42, y: 540, size: 26, min: 20, max: 350 }).svg);
    else if (deck.labels[0]) parts.push(text(deck.labels[0], { x: 40, y: 530, size: 44, max: 350, fill: GOLD }).svg);
    return frame(parts.join(""), { at: this.now() });
  }

  shelf(shelf: DeckShelf, decks: readonly SiteDeck[]): string {
    const parts = [sky, rays(600, -60, "#8fd0ff", 0.36, 18), tiles, text(shelf.label, { x: 40, y: 82, size: 58, min: 36, max: 1120, fill: GOLD }).svg];
    decks.slice(0, 3).forEach((deck, i) => {
      const y = 112 + i * 154;
      parts.push(`<rect x="28" y="${y}" width="1144" height="144" rx="18" fill="#071629" opacity=".55"/>`, cardGrid(deck.cards.map(this.art), 44, y + 11, 82, { columns: 8, gap: 5 }));
      parts.push(text(deck.name, { x: 756, y: y + (deck.stat ? 54 : 66), size: 30, min: 20, max: 400 }).svg);
      if (deck.stat) parts.push(text(percent(deck.stat.winRate), { x: 756, y: y + 116, size: 48, max: 200, fill: deck.stat.winRate >= 0.5 ? WIN : "#fff" }).svg, label(games(deck.stat.games), { x: 756 + measure(percent(deck.stat.winRate), 48) + 18, y: y + 114, size: 24, max: 220 }).svg);
      else parts.push(elixir(deck.elixir.toFixed(1), 756, y + 98, 38).svg);
    });
    return frame(parts.join(""), { note: shelf.games ? battles(shelf.games) : undefined, at: this.now() });
  }

  draft(finished: DraftResult | null): string {
    // Players who never gave a name are told apart by side.
    const result = finished && { ...finished, players: finished.players.map((player, i) => player.name === "Player" ? { ...player, name: `Player ${i + 1}` } : player) };
    const side = `<defs><linearGradient id="blueside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f7fe0"/><stop offset="1" stop-color="#0f2f66"/></linearGradient><linearGradient id="redside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e04a55"/><stop offset="1" stop-color="#5e1226"/></linearGradient></defs>`;
    if (result?.shared) {
      const cards = result.players[0]!.cards.map((entry) => this.key(entry.key, entry.form)); const [one, two] = result.players;
      return frame(`${side}<rect width="1200" height="630" fill="url(#sky)"/>${rays(600, 340, "#8fd0ff", 0.34, 16)}${tiles}${text(one!.name, { x: 540, y: 74, size: 46, min: 26, max: 480, anchor: "end", fill: "#9bd0ff" }).svg}${text("VS", { x: 600, y: 74, size: 40, max: 100, anchor: "middle", fill: GOLD }).svg}${text(two?.name ?? "", { x: 660, y: 74, size: 46, min: 26, max: 480, fill: "#ffa3a3" }).svg}${cardGrid(cards, 290, 100, 148, { gap: 10, rowGap: 8 })}`, { note: result.battle === "1v1" ? result.mode : `${result.mode} · ${result.battle}`, at: result.at });
    }
    const parts = [side, `<rect width="1200" height="630" fill="url(#redside)"/><path d="M0 0H650L550 630H0Z" fill="url(#blueside)"/><path d="M644 0H656L556 630H544Z" fill="#fff" opacity=".9"/>`, tiles];
    if (!result) {
      const mine = [this.key("hog-rider"), this.key("knight", "evolution"), this.key("fireball")]; const theirs = [this.key("mega-knight"), this.key("wizard", "hero"), this.key("miner")];
      parts.push(mine.map((item, i) => card(item, 50 + i * 118, 176 - (i === 1 ? 26 : 0), 208, { turn: -12 + i * 12 })).join(""), theirs.map((item, i) => card(item, 706 + i * 118, 176 - (i === 1 ? 26 : 0), 208, { turn: -12 + i * 12 })).join(""));
      parts.push(glow("dark", 600, 330, 260, "#050d1a", 0.8), text("Draft me", { x: 600, y: 108, size: 84, max: 900, anchor: "middle", fill: GOLD }).svg, text("VS", { x: 600, y: 376, size: 130, max: 300, anchor: "middle" }).svg);
      return frame(parts.join(""), { at: this.now() });
    }
    const width = 126; const span = width * 4 + 8 * 3;
    result.players.slice(0, 2).forEach((player, i) => {
      const x = i ? 1172 - span : 28;
      parts.push(text(player.name, { x: i ? 1168 : 32, y: 84, size: 54, min: 28, max: 420, anchor: i ? "end" : "start" }).svg, cardGrid(player.cards.map((entry) => this.key(entry.key, entry.form)), x, 162, width, { gap: 8, rowGap: 8 }));
      if (player.elixir !== null) { const drop = elixir(player.elixir.toFixed(1), 0, 0, 38); parts.push(`<g transform="translate(${i ? 1168 - drop.width : 32} 128)">${drop.svg}</g>`); }
    });
    parts.push(text("VS", { x: 600, y: 104, size: 76, max: 200, anchor: "middle", fill: GOLD }).svg);
    return frame(parts.join(""), { note: result.battle === "1v1" ? result.mode : `${result.mode} · ${result.battle}`, at: result.at });
  }

  roulette(): string {
    const reels = [["archers", "hog-rider", "zap"], ["valkyrie", "pekka", "the-log"], ["fireball", "mega-knight", "goblins"], ["prince", "wizard", "miner"], ["golem", "balloon", "bats"]]; const forms = ["evolution", "evolution", "base", "hero", "base"];
    const width = 144; const height = cardHeight(width); const x = 206; const y = 196;
    const windows = reels.map((reel, i) => {
      const left = x + i * (width + 17); const shift = [0, -9, 7, -5, 4][i]!;
      return `<clipPath id="reel${i}"><rect x="${left - 6}" y="${y}" width="${width + 12}" height="342" rx="16"/></clipPath><rect x="${left - 6}" y="${y}" width="${width + 12}" height="342" rx="16" fill="#0a1a30"/><g clip-path="url(#reel${i})">${reel.map((key, row) => card(this.key(key, row === 1 ? forms[i] : "base"), left, y + 62 + shift + (row - 1) * (height + 12), width, { shadow: false })).join("")}</g><rect x="${left - 6}" y="${y}" width="${width + 12}" height="342" rx="16" fill="url(#drum)"/>`;
    }).join("");
    const body = `${sky}${rays(600, 330, GOLD, 0.42, 18)}${tiles}<defs><linearGradient id="drum" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#050d1a" stop-opacity=".8"/><stop offset=".24" stop-color="#050d1a" stop-opacity="0"/><stop offset=".76" stop-color="#050d1a" stop-opacity="0"/><stop offset="1" stop-color="#050d1a" stop-opacity=".8"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe58a"/><stop offset=".5" stop-color="#ffc93c"/><stop offset="1" stop-color="#d98a0c"/></linearGradient></defs>`
      + `<rect x="176" y="168" width="848" height="396" rx="38" fill="#071120" opacity=".6"/><rect x="176" y="160" width="848" height="396" rx="38" fill="url(#gold)" stroke="#071120" stroke-width="6"/><rect x="194" y="184" width="812" height="366" rx="24" fill="#5b3405"/>${windows}`
      + `<path d="M150 336L200 367L150 398Z" fill="${RED}" stroke="#071120" stroke-width="6" stroke-linejoin="round"/><path d="M1050 336L1000 367L1050 398Z" fill="${RED}" stroke="#071120" stroke-width="6" stroke-linejoin="round"/>` + text("Deck Roulette", { x: 600, y: 116, size: 92, max: 1000, anchor: "middle", fill: "#fff" }).svg;
    return frame(body, { at: this.now() });
  }
}

/** Splits a name over at most three lines that fit. */
export function wrap(name: string, size: number, max: number): string[] {
  const lines: string[] = [];
  for (const word of name.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && (measure(`${last} ${word}`, size, DISPLAY) <= max || lines.length === 3)) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word);
  }
  return lines;
}
