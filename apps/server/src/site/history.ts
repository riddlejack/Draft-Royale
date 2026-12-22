import type { ArchiveSpan, BattlePageResult, BattleRow, BattleSeat, CardRecord, PlayedDeck, Rival, SiteCard, SiteDeck, Tally, PlayedDuel } from "@draft-royale/shared";
import { battleScore, battleTimeMs, cardToken, gameLevel, isDuel, normalizeTag, WIN_CONDITION_IDS, type ApiBattle, type Archive, type ArchivedBattle } from "@draft-royale/ledger";
import type { LedgerGate } from "./ledger-gate.js";
import { archetypeOf, baseKey } from "./names.js";
import { parseTokens } from "./shelves.js";

type BattleResult = BattleRow["result"];
/** Longest history read for one player. */
export const HISTORY_LIMIT = 5000;
const CHUNK = 400;
interface Seat extends BattleSeat { side: number; change: number | null; /** The deck of each round of a duel, known while the battle is in the log. */ rounds?: SiteCard[][] }
export interface Battle { id: string; t: number; mode: string; friendly: boolean; /** The players brought their own decks. */ chosen: boolean; /** Several rounds; the score counts rounds won. */ duel?: boolean; /** Fought against the defence another player left on their boat. */ boat?: boolean; seats: Seat[]; /** From the battle archive: the winning side is known, the score is not. */ archived?: { winner: number } }
export interface ModeNames { eventTitles: ReadonlyMap<number, string>; modeNames: ReadonlyMap<number, string> }

const decks = new Map<string, SiteCard[]>();
/** Players repeat the same few decks for thousands of battles; share one copy of each. */
function deck(tokens: string): SiteCard[] {
  let cards = decks.get(tokens);
  if (!cards) { if (decks.size > 20_000) decks.clear(); decks.set(tokens, cards = parseTokens(tokens)); }
  return cards;
}
export function modeLabel(type: string, mode: number, name: string, names: ModeNames): string {
  if (/^(friendly|clanMate)/i.test(type)) return "Friendly";
  if (type === "pathOfLegend") return "Ranked";
  if (/^boatBattle/i.test(type)) return "Boat Battle";
  if (/^(riverRace|warDay|collectionDay)/i.test(type)) return "Clan War";
  if (type === "tournament") return "Tournament";
  if (/^Ladder/i.test(name) || type === "PvP") return "Trophy Road";
  if (/^TeamVsTeam/i.test(name)) return "2v2";
  if (/^Challenge_AllCards/i.test(name)) return "Challenge";
  if (type === "competitiveDuel" || /duel|multideck/i.test(name)) return "Duel";
  const title = names.eventTitles.get(mode);
  if (title) return title;
  if (/chaos|^Crazy_Arena/i.test(name)) return "C.H.A.O.S";
  // "RR_Four_Card" and "202610_Event_Spooky_Chess" carry the season they belonged to.
  const plain = name.replace(/^(RR|\d{6})_?/, "").replace(/^Event_/i, "").replace(/_(Friendly|Ladder|Tournament|Competitive|EventDeck|NoSet)\b/gi, "").replace(/(Friendly|Ladder)$/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/Mode$/i, "").trim();
  return plain || "Other";
}
const chosenDeck = (selection: string) => ["", "collection", "eventDeck"].includes(selection);
const kindOf = (type: string, selection: string) => ({ ...(isDuel(type, selection) && { duel: true }), ...(/^boatBattle/i.test(type) && { boat: true }) });
const battleId = (t: number, seats: readonly { tag: string }[]) => `${t}-${seats.map((seat) => seat.tag.slice(1)).sort()[0]}`;

export function fromLog(log: readonly ApiBattle[], names: ModeNames): Battle[] {
  return log.flatMap((battle): Battle[] => {
    const t = battleTimeMs(battle.battleTime ?? "");
    const sides = [battle.team ?? [], battle.opponent ?? []];
    if (!Number.isFinite(t) || !sides[0]!.length || !sides[1]!.length) return [];
    const crowns = battleScore(battle);
    const seats = sides.flatMap((side, index) => side.map((seat): Seat => {
      const cards = seat.cards ?? [];
      return {
        tag: normalizeTag(seat.tag ?? "") ?? "", name: seat.name ?? seat.tag ?? "", crowns: crowns[index]!, side: index, change: seat.trophyChange ?? null,
        cards: cards.length === 8 ? deck(cards.map(cardToken).join("-")) : [], ...(seat.rounds && { rounds: seat.rounds.flatMap((round) => round.cards?.length === 8 ? [deck(round.cards.map(cardToken).join("-"))] : []) }), level: cards.length ? Math.round(cards.reduce((sum, card) => sum + gameLevel(card), 0) / cards.length * 10) / 10 : null,
      };
    }));
    if (seats.some((seat) => !seat.tag)) return [];
    const type = battle.type ?? "";
    const mode = battle.gameMode?.id ?? 0;
    return [{ id: battleId(t, seats), t, mode: modeLabel(type, mode, battle.gameMode?.name ?? "", names), friendly: /^(friendly|clanMate)/i.test(type), chosen: chosenDeck(battle.deckSelection ?? ""), ...kindOf(type, battle.deckSelection ?? ""), seats }];
  });
}

interface SeatRow { id: number; t: number; mode: number; type: string; chosen: string; side: number; result: number; crowns: number; level: number | null; change: number | null; tag: string; name: string | null; cards: string | null }
/** Reads battles in slices so that a long history never holds up other visitors. */
async function load(gate: LedgerGate, ids: number[], names: ModeNames): Promise<Battle[]> {
  const out: Battle[] = [];
  for (let start = 0; start < ids.length; start += CHUNK) {
    const rows = gate.use((ledger) => ledger.all<SeatRow>(`SELECT b.id,b.t,b.mode,b.type,b.chosen,s.side,s.result,s.crowns,s.level,s.change,p.tag,p.name,d.cards
      FROM json_each(?) j CROSS JOIN battle b ON b.id=j.value CROSS JOIN seat s ON s.battle=b.id CROSS JOIN player p ON p.id=s.pid LEFT JOIN deck d ON d.id=s.deck`, JSON.stringify(ids.slice(start, start + CHUNK))), []);
    const battles = new Map<number, Battle>();
    for (const row of rows) {
      let battle = battles.get(row.id);
      if (!battle) battles.set(row.id, battle = { id: "", t: row.t, mode: modeLabel(row.type, row.mode, names.modeNames.get(row.mode) ?? "", names), friendly: /^(friendly|clanMate)/i.test(row.type), chosen: chosenDeck(row.chosen), ...kindOf(row.type, row.chosen), seats: [] });
      battle.seats.push({ tag: row.tag, name: row.name ?? row.tag, crowns: row.crowns, side: row.side, change: row.change, cards: row.cards ? deck(row.cards) : [], level: row.level === null ? null : Math.round(row.level * 10) / 10 });
    }
    for (const battle of battles.values()) { battle.id = battleId(battle.t, battle.seats); out.push(battle); }
    if (start + CHUNK < ids.length) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return out;
}
/** The archive names modes the way the game does inside, without the battle type that the log adds. */
const archiveMode = (name: string, names: ModeNames) => modeLabel(/^Ranked1v1/i.test(name) ? "pathOfLegend" : "", 0, name, names);
const dealt = (mode: string) => /draft|pick/i.test(mode);
const archiveCards = new Map<string, SiteCard>();
/** Archived opponents rarely repeat a deck, so the cards are shared instead. */
const archiveDeck = (tokens: readonly string[]) => tokens.map((token) => {
  let card = archiveCards.get(token);
  if (!card) archiveCards.set(token, card = parseTokens(token)[0]!);
  return card;
});
function fromArchive(gate: LedgerGate, tag: string, list: readonly ArchivedBattle[], names: ModeNames): Battle[] {
  if (!list.length) return [];
  const known = new Map(gate.use((ledger) => ledger.all<{ tag: string; name: string | null }>("SELECT p.tag,p.name FROM json_each(?) j CROSS JOIN player p ON p.tag=j.value", JSON.stringify([...new Set([tag, ...list.map((entry) => entry.opponent)])])), []).map((row) => [row.tag, row.name]));
  const seat = (owner: string, side: number, cards: readonly string[], level: number): Seat => ({ tag: owner, name: known.get(owner) ?? owner, crowns: null, side, change: null, cards: archiveDeck(cards), level: Math.round(level * 10) / 10 });
  return list.map((entry): Battle => {
    const seats = [seat(tag, 0, entry.cards, entry.level), seat(entry.opponent, 1, entry.opposing, entry.opposingLevel)];
    return { id: battleId(entry.t, seats), t: entry.t, mode: archiveMode(entry.mode, names), friendly: false, chosen: !dealt(entry.mode), seats, archived: { winner: entry.won ? 0 : 1 } };
  });
}
/** Newest first. A battle in both places is kept from the last source: the archive knows least, the log has the current name. */
const merge = (...oldestSource: Battle[][]) => [...new Map(oldestSource.flat().map((battle) => [battle.id, battle])).values()].sort((a, b) => b.t - a.t);

export async function playerHistory(gate: LedgerGate, tag: string, fresh: Battle[], names: ModeNames, archive: Archive): Promise<Battle[]> {
  const ids = gate.use((ledger) => ledger.all<{ battle: number }>("SELECT battle FROM seat WHERE pid=(SELECT id FROM player WHERE tag=?) ORDER BY battle DESC LIMIT ?", tag, HISTORY_LIMIT), []).map((row) => row.battle);
  return merge(fromArchive(gate, tag, archive.history(tag), names), await load(gate, ids, names), fresh);
}
/** Every battle two players share, however long ago. */
export async function sharedHistory(gate: LedgerGate, a: string, b: string, fresh: Battle[], names: ModeNames, archive: Archive): Promise<Battle[]> {
  const ids = gate.use((ledger) => ledger.all<{ battle: number }>(`SELECT s.battle FROM seat s WHERE s.pid=(SELECT id FROM player WHERE tag=?)
    AND EXISTS (SELECT 1 FROM seat o WHERE o.pid=(SELECT id FROM player WHERE tag=?) AND o.battle=s.battle) ORDER BY s.battle DESC LIMIT ?`, a, b, HISTORY_LIMIT), []).map((row) => row.battle);
  const both = (battle: Battle) => !battle.boat && battle.seats.some((seat) => seat.tag === a) && battle.seats.some((seat) => seat.tag === b);
  return merge(fromArchive(gate, a, archive.versus(a, b), names), (await load(gate, ids, names)).filter(both), fresh.filter(both));
}

const DUEL_SPAN_MS = 14 * 86_400_000;
/** The set a player last brought to duels and Clan War: newest decks first, each only if it shares no card with the ones before it. */
export function lastDuel(list: readonly View[]): PlayedDuel | null {
  const decks: SiteCard[][] = []; const used = new Set<number>(); let at = 0;
  for (const { battle, me } of list) {
    if (at && at - battle.t > DUEL_SPAN_MS) break;
    for (const cards of battle.duel ? me.rounds ?? [] : battle.mode === "Clan War" && battle.chosen && me.cards.length === 8 ? [me.cards] : []) {
      if (decks.length === 4 || cards.some((card) => used.has(card.id))) continue;
      decks.push(cards); cards.forEach((card) => used.add(card.id)); at ||= battle.t;
    }
  }
  return decks.length ? { at: new Date(at).toISOString(), decks } : null;
}

// Counting ---------------------------------------------------------------------------------------------------------

export const emptyTally = (): Tally => ({ games: 0, wins: 0, losses: 0, draws: 0 });
export function count(tally: Tally, result: BattleResult) { tally.games += 1; tally[result === "win" ? "wins" : result === "loss" ? "losses" : "draws"] += 1; return tally; }
export const flip = (result: BattleResult): BattleResult => result === "win" ? "loss" : result === "loss" ? "win" : "draw";

/** One battle as this player saw it. */
export interface View { battle: Battle; me: Seat; mates: Seat[]; opponents: Seat[]; result: BattleResult }
export function views(battles: readonly Battle[], tag: string): View[] {
  return battles.flatMap((battle): View[] => {
    const me = battle.seats.find((seat) => seat.tag === tag);
    const opponents = me ? battle.seats.filter((seat) => seat.side !== me.side) : [];
    if (!me || !opponents.length) return [];
    // A boat is defended by a longer list of cards, not by its owner, who was not playing.
    if (battle.boat && me.cards.length !== 8) return [];
    const gap = battle.archived ? (battle.archived.winner === me.side ? 1 : -1) : (me.crowns ?? 0) - (opponents[0]!.crowns ?? 0);
    // Duels stored before rounds were counted can look drawn by crowns, which a duel cannot be.
    if (battle.duel && gap === 0) return [];
    return [{ battle, me, opponents, mates: battle.seats.filter((seat) => seat.side === me.side && seat !== me), result: gap > 0 ? "win" : gap < 0 ? "loss" : "draw" }];
  });
}
const publicSeat = ({ tag, name, crowns, cards, level }: Seat): BattleSeat => ({ tag, name, crowns, cards, level });
const score = (me: Seat, other: Seat): [number, number] | null => me.crowns === null || other.crowns === null ? null : [me.crowns, other.crowns];
export const toRow = ({ battle, me, mates, opponents, result }: View): BattleRow => ({
  id: battle.id, at: new Date(battle.t).toISOString(), mode: battle.mode, friendly: battle.friendly, result, crowns: score(me, opponents[0]!), trophyChange: me.change, ...(battle.archived && { archived: true }),
  team: [me, ...mates].map(publicSeat), opponents: opponents.map(publicSeat),
});
export const overall = (list: readonly View[]) => list.reduce((tally, view) => count(tally, view.result), emptyTally());
/** Battles seen by this site itself. The archive ends long before those begin, so runs and "recent" never reach into it. */
export const live = (list: readonly View[]) => list.filter((view) => !view.battle.archived);
export function archiveSpan(list: readonly View[]): ArchiveSpan | null {
  const old = list.filter((view) => view.battle.archived);
  return old.length ? { from: new Date(old.at(-1)!.battle.t).toISOString(), to: new Date(old[0]!.battle.t).toISOString(), tally: overall(old) } : null;
}
export const since = (list: readonly View[]) => { const first = live(list).at(-1); return first ? new Date(first.battle.t).toISOString() : null; };
export function streak(results: readonly BattleResult[]): number {
  const first = results[0];
  if (!first || first === "draw") return 0;
  const end = results.findIndex((result) => result !== first);
  return (end < 0 ? results.length : end) * (first === "win" ? 1 : -1);
}
function grouped<K>(entries: Iterable<readonly [K, BattleResult]>): Map<K, Tally> {
  const out = new Map<K, Tally>();
  for (const [key, result] of entries) { let tally = out.get(key); if (!tally) out.set(key, tally = emptyTally()); count(tally, result); }
  return out;
}
export const byMode = (list: readonly View[]) => [...grouped(list.map((view) => [view.battle.mode, view.result] as const))].map(([mode, tally]) => ({ mode, tally })).sort((a, b) => b.tally.games - a.tally.games);

/** Battles where another player was on the other side, not a boat's fixed defence. */
export const met = (list: readonly View[]) => list.filter((view) => !view.battle.boat);
/** Anyone met on the other side at least twice, most played first. */
export function rivals(list: readonly View[], minimum = 2): Rival[] {
  const found = new Map<string, { name: string; lastAt: number; tally: Tally; results: BattleResult[] }>();
  for (const view of met(list)) for (const seat of view.opponents) {
    let rival = found.get(seat.tag);
    if (!rival) found.set(seat.tag, rival = { name: seat.name, lastAt: view.battle.t, tally: emptyTally(), results: [] });
    count(rival.tally, view.result);
    if (!view.battle.archived) rival.results.push(view.result);
  }
  return [...found].filter(([, rival]) => rival.tally.games >= minimum).map(([tag, rival]): Rival => ({
    tag, name: rival.name, tally: rival.tally, streak: streak(rival.results), lastAt: new Date(rival.lastAt).toISOString(), recent: rival.results.slice(0, 10),
  })).sort((a, b) => b.tally.games - a.tally.games || b.lastAt.localeCompare(a.lastAt));
}
const points = (tally: Tally) => tally.wins + tally.draws / 2;
/**
 * Opposing cards this player loses to and beats most, compared with how they usually do.
 * Only one-against-one battles with chosen decks: anything else says little about a single card.
 */
export function cardRecords(list: readonly View[], limit = 6): { nemeses: CardRecord[]; victims: CardRecord[] } {
  const fair = list.filter((view) => view.battle.chosen && view.opponents.length === 1);
  const usual = fair.length ? points(overall(fair)) / fair.length : 0.5;
  const minimum = Math.max(4, Math.min(12, Math.round(fair.length * 0.04)));
  const cards = [...grouped(fair.flatMap((view) => view.opponents[0]!.cards.map((card) => [card.id, view.result] as const)))]
    .filter(([, tally]) => tally.games >= minimum).map(([id, tally]) => ({ card: { id, form: "base" as const }, tally, edge: (points(tally) + usual * 8) / (tally.games + 8) - usual }));
  type Entry = (typeof cards)[number];
  // Cards that always come together tie; the one the deck is built around says the most.
  const tie = (a: Entry, b: Entry) => Number(WIN_CONDITION_IDS.has(b.card.id)) - Number(WIN_CONDITION_IDS.has(a.card.id)) || b.tally.games - a.tally.games;
  const plain = ({ card, tally }: CardRecord): CardRecord => ({ card, tally });
  // A card only owns someone who loses to it more often than not, however well they do otherwise.
  return {
    nemeses: cards.filter((entry) => entry.edge < 0 && entry.tally.losses > Math.max(1, entry.tally.wins)).sort((a, b) => a.edge - b.edge || tie(a, b)).slice(0, limit).map(plain),
    victims: cards.filter((entry) => entry.edge > 0 && entry.tally.wins > Math.max(1, entry.tally.losses)).sort((a, b) => b.edge - a.edge || tie(a, b)).slice(0, limit).map(plain),
  };
}
/** Record against each kind of deck. */
export const againstArchetypes = (list: readonly View[]) => [...grouped(list.filter((view) => view.battle.chosen && view.opponents.length === 1 && view.opponents[0]!.cards.length === 8)
  .map((view) => [archetypeOf(view.opponents[0]!.cards), view.result] as const))].filter(([name, tally]) => name !== "Other" && tally.games >= 2).map(([archetype, tally]) => ({ archetype, tally })).sort((a, b) => b.tally.games - a.tally.games);

/** Decks this player brought themselves; versions with different forms count as one, shown as last played. */
export function playedDecks(list: readonly View[], describe: (decks: SiteCard[][]) => SiteDeck[], limit = 12): PlayedDeck[] {
  const found = new Map<string, { cards: SiteCard[]; tally: Tally; lastAt: number }>();
  for (const view of list) {
    if (!view.battle.chosen || view.me.cards.length !== 8) continue;
    const key = baseKey(view.me.cards);
    let entry = found.get(key);
    if (!entry) found.set(key, entry = { cards: view.me.cards, tally: emptyTally(), lastAt: view.battle.t });
    count(entry.tally, view.result);
  }
  const shown = [...found.values()].sort((a, b) => b.tally.games - a.tally.games || b.lastAt - a.lastAt).slice(0, limit);
  return describe(shown.map((entry) => entry.cards)).map((deck, at) => ({ deck, tally: shown[at]!.tally, lastAt: new Date(shown[at]!.lastAt).toISOString() }));
}
/** The cards a player brings against one rival, by how far their wins outnumber their losses. */
export function broughtCards(list: readonly View[], limit = 8): CardRecord[] {
  return [...grouped(list.filter((view) => view.battle.chosen).flatMap((view) => view.me.cards.map((card) => [card.id, view.result] as const)))]
    .filter(([, tally]) => tally.wins > 0).sort((a, b) => (b[1].wins - b[1].losses) - (a[1].wins - a[1].losses) || b[1].wins - a[1].wins).slice(0, limit).map(([id, tally]) => ({ card: { id, form: "base" }, tally }));
}
export function page(list: readonly View[], options: { before?: number | null; mode?: string | null; vs?: string | null; limit?: number }): BattlePageResult {
  const limit = options.limit ?? 30;
  const wanted = list.filter((view) => (!options.before || view.battle.t < options.before) && (!options.mode || view.battle.mode.toLowerCase() === options.mode.toLowerCase()) && (!options.vs || view.opponents.some((seat) => seat.tag === options.vs)));
  const shown = wanted.slice(0, limit);
  return { battles: shown.map(toRow), next: wanted.length > limit ? String(shown.at(-1)!.battle.t) : null };
}
