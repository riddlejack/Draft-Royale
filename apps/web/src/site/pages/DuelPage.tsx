import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Bookmark, ClipboardPaste, RefreshCw, RotateCcw, Sparkles, Undo2 } from "lucide-react";
import type { FitDeck, PlayerDuel, SiteCard } from "@draft-royale/shared";
import { fitScore, rankFit } from "@draft-royale/shared";
import { deckIdentity, emptySlots, filled, formsIn, isChampion, toSiteDeck, toSlots, turnCard, type Slots } from "../../arena/decks/deckForms";
import { useShelfDecks } from "../../arena/decks/useShelfDecks";
import { useApi } from "../api";
import { cardNumbers } from "../card-filters";
import { CardBrowser } from "../CardBrowser";
import { cardArt, cardName, useCards } from "../cards";
import { useMe } from "../me";
import { useMine, type Mine } from "../mine";
import { Link, navigate, tagPath, useSearch } from "../router";
import { ago, Elixir, FitTag, isFit, OpenInGame, ShareButton, Skeleton, toast } from "../ui";
import { BuildSwitch, PasteSheet, Slot, slotFilter, SwapSheet } from "./build-parts";
import { anotherDeck, cardCount, decodeDuel, DUEL_DECKS, DUEL_ENOUGH, DUEL_NAME, duelPath, emptyDuel, encodeDuel, fillDuel, fromPlayed, holders, keepDuel, moveCard, readDuel, readyDecks, savedDuels, saveDuel, swapIn, takeCard, useSavedDuels, type DuelBoard, type Spot } from "./duel-board";
import "./build.css";
import "./duel.css";

const SPOTS = Array.from({ length: DUEL_DECKS }, (_, index) => index);
const spot = (value: string): Spot => { const [deck, slot] = value.split(".").map(Number); return { deck: deck!, slot: slot! }; };

export default function DuelPage() {
  const cards = useCards(); const me = useMe(); const { mine } = useMine(); const search = useSearch(); const shelves = useShelfDecks(); const saved = useSavedDuels();
  const own = useApi<PlayerDuel>(me ? `/api/players/${tagPath(me.tag)}/duel` : null); const played = own.data?.played ?? null;
  const [board, setBoard] = useState<DuelBoard>(() => readDuel() ?? emptyDuel()); const [past, setPast] = useState<DuelBoard[]>([]);
  const [active, setActive] = useState(0); const [aim, setAim] = useState<number | null>(null); const [pasting, setPasting] = useState(false); const [swap, setSwap] = useState<number | null>(null); const [said, setSaid] = useState<{ text: string } | null>(null);
  const { decks, name } = board; const current = useRef(board); current.current = board;
  // Someone who has never had a set here starts from the decks they last brought to a duel.
  const untouched = useRef(readDuel() === null && !new URLSearchParams(search).has("set")); const [fromGame, setFromGame] = useState(false);

  const apply = useCallback((next: DuelBoard) => { current.current = next; setBoard(next); keepDuel(next); }, []);
  const change = useCallback((next: Partial<DuelBoard> | null, text = "") => {
    if (!next) return false;
    const before = current.current; untouched.current = false; setPast((list) => [...list.slice(-30), before]); apply({ ...before, ...next }); setFromGame(false); setSaid(text ? { text } : null); return true;
  }, [apply]);
  const undo = () => { const back = past.at(-1); if (!back) return; setPast(past.slice(0, -1)); apply(back); setAim(null); setSaid(null); };
  useEffect(() => { if (!said) return; const timer = setTimeout(() => setSaid(null), 5000); return () => clearTimeout(timer); }, [said]);

  // The address always holds the whole set, so it can be copied, reloaded and sent as it is.
  const query = new URLSearchParams(search); const wanted = query.get("set") ?? ""; const wantedName = query.get("name")?.slice(0, 60) || DUEL_NAME; const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!cards.size || !wanted || opened.current === wanted) return;
    opened.current = wanted; const next = decodeDuel(wanted);
    if (!next) { toast("That link is not valid"); navigate("/build/duel", { replace: true }); return; }
    if (wanted !== encodeDuel(current.current.decks)) change({ id: savedDuels().find((entry) => entry.set === wanted && entry.name === wantedName)?.id ?? null, name: wantedName, decks: next.map((deck) => deck.map((card) => card && cards.has(card.id) ? card : null)) });
  }, [wanted, wantedName, cards, change]);
  const path = duelPath(decks, name);
  useEffect(() => {
    if (!cards.size || (wanted && opened.current !== wanted)) return;
    opened.current = encodeDuel(decks); navigate(path, { replace: true, keepScroll: true });
  }, [path, cards.size]);
  useEffect(() => {
    if (!untouched.current || !played || !cards.size || cardCount(current.current.decks)) return;
    untouched.current = false; apply({ ...current.current, decks: fromPlayed(played.decks, cards) }); setFromGame(true);
  }, [played, cards, apply]);

  const held = useMemo(() => holders(decks), [decks]); const total = held.size; const ready = readyDecks(decks);
  const chosen = useMemo(() => new Set(filled(decks[active]!).map((card) => card.id)), [decks, active]);
  const taken = useMemo(() => new Map([...held].filter(([, deck]) => deck !== active).map(([id, deck]) => [id, deck + 1])), [held, active]);
  const all = useMemo(() => [...cards.values()], [cards]); const numbers = useMemo(() => cardNumbers(shelves.all), [shelves.all]); const only = useMemo(() => slotFilter(aim, () => setAim(null)), [aim]);
  const pool = useMemo(() => ({ decks: ranked(shelves, own.data, mine), cards, owned: mine?.owned }), [shelves.pages, own.data, mine, cards]);
  const waiting = !pool.decks.length || (Boolean(me) && own.loading);

  // On a wide screen the decks scroll away above the cards; a small copy of them stays while they are gone.
  const [away, setAway] = useState(false); const list = useRef<HTMLDivElement>(null); const browser = useRef<HTMLDivElement>(null);
  useEffect(() => { const watch = new IntersectionObserver(([entry]) => setAway(!entry!.isIntersecting && entry!.boundingClientRect.top < 0), { rootMargin: "-140px 0px 0px" }); watch.observe(list.current!); return () => watch.disconnect(); }, []);

  const pick = (deck: number) => { setActive(deck); setAim(null); };
  const tap = (id: number) => {
    const at = held.get(id); const card = cards.get(id); const now = decks[active]!;
    if (at === active) { change({ decks: decks.map((deck, index) => index === active ? deck.map((slot) => slot?.id === id ? null : slot) : deck) }); return; }
    const next = takeCard(decks, active, id, cards, aim ?? undefined);
    if (next) { change({ decks: next }, at === undefined ? "" : `${cardName(card)} moved from deck ${at + 1}`); setAim(null); return; }
    if (now.every(Boolean)) { setSwap(id); return; }
    toast(isChampion(card) ? "Champions go in Hero or Wild" : "That card does not fit there");
  };
  const swapFor = (slot: number) => { const next = swap === null ? null : swapIn(decks, active, swap, slot, cards); if (next) change({ decks: next }); else toast("That card does not fit there"); setSwap(null); };
  const press = (deck: number, slot: number) => {
    if (decks[deck]![slot]) { change({ decks: decks.map((entry, index) => index === deck ? entry.map((card, at) => at === slot ? null : card) : entry) }); setActive(deck); setAim(null); return; }
    setAim(deck === active && aim === slot ? null : slot); setActive(deck);
    const top = browser.current?.getBoundingClientRect().top ?? 0;
    if (top > innerHeight * .6) scrollBy({ top: top - (innerWidth > 900 ? 150 : 160), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const fill = () => {
    // With nothing chosen yet, the server's own pick for this account knows more: it also adapts decks to the cards that are missing.
    const next = !total && own.data?.decks.length === DUEL_DECKS ? own.data.decks.map((deck) => toSlots(deck.cards, cards)) : fillDuel(decks, pool);
    if (cardCount(next) > total) change({ decks: next }); else toast("No deck fits the cards that are left");
    setAim(null);
  };
  const another = (deck: number) => { const next = anotherDeck(decks, deck, pool); if (next) change({ decks: next }); else toast("No other deck fits"); };
  const paste = (deck: readonly SiteCard[]) => { const ids = new Set(deck.map((card) => card.id)); change({ decks: decks.map((entry, index) => index === active ? toSlots(deck, cards) : entry.map((card) => card && ids.has(card.id) ? null : card)) }); setPasting(false); };
  const kept = saved.find((entry) => entry.set === encodeDuel(decks) && entry.name === (name.trim() || DUEL_NAME));
  const save = () => { if (kept) { navigate("/saved"); return; } apply({ ...board, id: saveDuel(board) }); toast("Saved"); };

  return <main className={`page build duel${away ? " is-away" : ""}`}>
    <header className="row spread bd-head"><h1 className="h1">Build</h1><BuildSwitch duel /><span className="row">
      <button className="btn sm icon" aria-label="Undo" title="Undo" disabled={!past.length} onClick={undo}><Undo2 size={17} /></button>
      <button className="btn sm icon" aria-label="Clear" title="Clear" disabled={!total} onClick={() => { change({ ...emptyDuel() }); setAim(null); }}><RotateCcw size={16} /></button>
      <button className="btn sm icon" aria-label="Paste a deck" title="Paste a deck" onClick={() => setPasting(true)}><ClipboardPaste size={16} /></button>
    </span></header>
    <div className="du-tools">
      <input className="du-name" value={name} maxLength={60} aria-label="Set name" onFocus={(event) => event.currentTarget.select()} onChange={(event) => apply({ ...board, name: event.target.value })} onBlur={() => { if (!name.trim()) apply({ ...board, name: DUEL_NAME }); }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      <span className="du-state">{ready >= DUEL_ENOUGH ? <span className="tag ready">Ready to duel</span> : <span className="tag">{ready} of {DUEL_DECKS} decks</span>}</span>
      <div className="du-actions">
        {total < DUEL_DECKS * 8 && <button className="btn gold" disabled={waiting} onClick={fill}><Sparkles size={17} />{total ? "Fill the rest" : "Fill for me"}</button>}
        {!total && played && <button className="btn" onClick={() => { change({ decks: fromPlayed(played.decks, cards) }); setFromGame(true); }}>My last duel</button>}
        {!me && <Link className="btn" to="/me">Use my levels</Link>}
        {total > 0 && <><button className="btn" aria-pressed={Boolean(kept)} onClick={save}><Bookmark size={16} fill={kept ? "currentColor" : "none"} />{kept ? "Saved" : "Save"}</button><ShareButton path={path} title={name} /></>}
      </div>
      {fromGame && played && <p className="small dim du-from">Your last duel decks, {ago(played.at)}</p>}
    </div>
    <div className="du-strip" role="tablist" aria-label="Decks">{SPOTS.map((index) => <Mini key={index} index={index} deck={decks[index]!} on={index === active} onPick={pick} />)}</div>
    <div className="du-decks" ref={list}>{SPOTS.map((index) => <Deck key={index} index={index} deck={decks[index]!} on={index === active} aim={index === active ? aim : null} mine={mine} waiting={waiting} onPick={pick} onPress={press} onAnother={another}
      onTurn={(slot) => change({ decks: decks.map((entry, at) => at === index ? turnCard(entry, slot, cards) : entry) })} onMove={(from, to) => { const next = moveCard(decks, spot(from), to, cards); if (next) change({ decks: next }); else toast("That card does not fit there"); }} />)}</div>
    {cards.size ? <div className="du-cards" ref={browser} style={{ "--deck": `var(--d${active + 1})` } as CSSProperties}><CardBrowser cards={all} chosen={chosen} taken={taken} owned={mine?.owned} target={mine?.target} numbers={numbers} only={only} onTap={tap} /></div> : <Skeleton height={320} />}
    {said && <div className="du-said" role="status"><span className="truncate">{said.text}</span><button onClick={undo}>Undo</button></div>}
    {swap !== null && <SwapSheet id={swap} deck={decks[active]!} owned={mine?.owned} target={mine?.target} onClose={() => setSwap(null)} onSwap={swapFor} />}
    {pasting && <PasteSheet cards={cards} onClose={() => setPasting(false)} onDeck={paste} />}
  </main>;
}

/** Real decks for filling, the ones this account plays best first. Event decks are left out: duels are played with the normal rules. */
function ranked({ shelves, pages }: ReturnType<typeof useShelfDecks>, own: PlayerDuel | null, mine: Mine | null): FitDeck[] {
  const found = shelves.filter((shelf) => shelf.kind !== "event").flatMap((shelf) => pages.get(shelf.key)?.decks ?? []);
  const fits = mine ? [...own?.decks ?? [], ...found].map((deck) => mine.fit(deck)) : found.map((deck): FitDeck => ({ ...deck, fit: 100, status: "ready", averageLevel: 0, missing: [], lockedForms: [], upgrades: [] }));
  const best = new Map<string, FitDeck>();
  for (const deck of fits) { const key = deckIdentity(deck.cards); const known = best.get(key); if (!known || (deck.stat?.games ?? 0) > (known.stat?.games ?? 0)) best.set(key, deck); }
  return [...best.values()].sort(mine ? rankFit : (a, b) => fitScore(b) - fitScore(a));
}

function Mini({ index, deck, on, onPick }: { index: number; deck: Slots; on: boolean; onPick: (index: number) => void }) {
  const cards = useCards(); const count = filled(deck).length;
  return <button type="button" role="tab" aria-selected={on} className="du-mini" data-deck={index + 1} onClick={() => onPick(index)} aria-label={`Deck ${index + 1}, ${count} of 8 cards`}>
    <span className="du-mini-head"><b>{index + 1}</b>{count === 8 ? "✓" : `${count}/8`}</span>
    <span className="du-mini-cards">{deck.map((card, slot) => card ? <img key={slot} src={cardArt(cards.get(card.id), card.form)} alt="" draggable={false} /> : <i key={slot} />)}</span>
  </button>;
}

function Deck({ index, deck, on, aim, mine, waiting, onPick, onPress, onAnother, onTurn, onMove }: { index: number; deck: Slots; on: boolean; aim: number | null; mine: Mine | null; waiting: boolean; onPick: (index: number) => void; onPress: (deck: number, slot: number) => void; onAnother: (index: number) => void; onTurn: (slot: number) => void; onMove: (from: string, to: Spot) => void }) {
  const cards = useCards(); const site = useMemo(() => { const own = filled(deck); return own.length && cards.size ? toSiteDeck(own, cards) : null; }, [deck, cards]);
  const full = filled(deck).length === 8; const fit = full && site && mine ? mine.fit(site) : null;
  return <section className={`panel du-deck${on ? " is-on" : ""}`} data-deck={index + 1} aria-label={`Deck ${index + 1}`}>
    <button type="button" className="du-head" onClick={() => onPick(index)} aria-pressed={on}><b>{index + 1}</b><strong className="truncate">{full && site ? site.name.replace(/ [\d.]+$/, "") : `${filled(deck).length} / 8`}</strong>{site && <Elixir value={site.elixir} />}</button>
    <div className="bd-slots">{(deck.length ? deck : emptySlots()).map((card, slot) => <Slot key={slot} drag={`${index}.${slot}`} index={slot} card={card} aimed={aim === slot} owned={mine?.owned} target={mine?.target} onPress={(at) => onPress(index, at)} onTurn={card && formsIn(cards.get(card.id), slot).length > 2 ? onTurn : undefined} onDrop={(from, to) => onMove(from.includes(".") ? from : `${index}.${from}`, { deck: index, slot: to })} />)}</div>
    <div className="du-foot">{fit && isFit(fit) ? <FitTag deck={fit} /> : <span />}<button type="button" className="btn sm icon" aria-label={`Another deck ${index + 1}`} title="Another deck" disabled={waiting} onClick={() => onAnother(index)}><RefreshCw size={16} /></button>{full && site && <OpenInGame deck={site} small />}</div>
  </section>;
}
