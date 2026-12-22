import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bird, ClipboardPaste, Flame, RotateCcw, Target, Undo2 } from "lucide-react";
import type { DeckPage, OwnedCard, PlayerPage, SiteCard, SiteDeck } from "@draft-royale/shared";
import { parseDeckKey, siteDeckKey, targetLevel } from "@draft-royale/shared";
import { archetypeOf, averageElixir, deckGaps, deckIdentity, emptySlots, filled, formsIn, turnCard, isChampion, placeCard, swapSlots, toSiteDeck, toSlots, type DeckGap, type Slots } from "../../arena/decks/deckForms";
import { SaveDeckButton } from "../../arena/decks/SaveDeckButton";
import { useShelfDecks } from "../../arena/decks/useShelfDecks";
import { useApi } from "../api";
import { cardNumbers } from "../card-filters";
import { CardBrowser } from "../CardBrowser";
import { useCards } from "../cards";
import { DeckFixes } from "../DeckFixes";
import { useMe } from "../me";
import { Link, navigate, tagPath, useSearch } from "../router";
import { CardArt, compact, Empty, OpenInGame, ownedMap, percent, ShareButton, Skeleton, toast } from "../ui";
import { keepBoard, readBoard } from "./build-board";
import { BuildSwitch, PasteSheet, Slot, slotFilter, SwapSheet } from "./build-parts";
import { swapIn } from "./duel-board";
import { DECIDING_GAMES, goesWellWith, nearestDecks } from "./build-math";
import "./build.css";

const GAPS: Record<DeckGap, { label: string; icon: typeof Bird }> = { win: { label: "No win condition", icon: Target }, air: { label: "No air defence", icon: Bird }, spell: { label: "No spell", icon: Flame } };

/** Tells the filters under a board that stays on screen how far down they have to stop. */
function useBoardHeight() {
  return useCallback((box: HTMLElement | null) => {
    if (!box) return;
    const watch = new ResizeObserver(([entry]) => document.documentElement.style.setProperty("--board-h", `${Math.round(entry!.borderBoxSize[0]!.blockSize)}px`)); watch.observe(box);
    return () => watch.disconnect();
  }, []);
}

export default function BuildPage() {
  const cards = useCards(); const me = useMe(); const search = useSearch(); const shelves = useShelfDecks();
  const player = useApi<PlayerPage>(me ? `/api/players/${tagPath(me.tag)}` : null);
  const owned = useMemo(() => ownedMap(player.data?.player.cards), [player.data]); const target = useMemo(() => player.data ? targetLevel(player.data.player.cards) : undefined, [player.data]);
  const [slots, setSlots] = useState<Slots>(() => readBoard() ?? emptySlots()); const [past, setPast] = useState<Slots[]>([]);
  const [aim, setAim] = useState<number | null>(null); const [tab, setTab] = useState<"cards" | "decks">("cards"); const [pasting, setPasting] = useState(false); const [swap, setSwap] = useState<number | null>(null);
  const deck = useMemo(() => filled(slots), [slots]); const full = deck.length === 8; const key = full ? siteDeckKey(deck) : "";
  const known = useApi<DeckPage>(key ? `/api/site/deck/${key}` : null);
  const current = useRef(slots); current.current = slots;

  const change = useCallback((next: Slots | null) => {
    const before = current.current; if (!next || next === before) return false;
    setPast((list) => [...list.slice(-30), before]); setSlots(next); keepBoard(next); current.current = next; return true;
  }, []);
  const undo = () => { const back = past.at(-1); if (!back) return; setPast(past.slice(0, -1)); setSlots(back); keepBoard(back); setAim(null); };

  // The address always holds a finished deck, so copying it from the browser shares the right thing.
  const wanted = new URLSearchParams(search).get("deck") ?? ""; const opened = useRef("");
  useEffect(() => {
    if (!cards.size || !wanted || opened.current === wanted) return;
    opened.current = wanted; const next = parseDeckKey(wanted);
    if (!next) { toast("That deck link is not valid"); navigate("/build", { replace: true }); return; }
    const placed = toSlots(next.filter((card) => cards.has(card.id)), cards);
    if (siteDeckKey(filled(placed)) !== siteDeckKey(filled(current.current))) change(placed);
  }, [wanted, cards, change]);
  useEffect(() => {
    if (!cards.size || (wanted && opened.current !== wanted) || key === wanted) return;
    opened.current = key; navigate(key ? `/build?deck=${key}` : "/build", { replace: true, keepScroll: true });
  }, [key, cards.size]);

  const tap = useCallback((id: number) => {
    const now = current.current; const at = now.findIndex((slot) => slot?.id === id);
    if (at >= 0) { change(now.map((slot, index) => index === at ? null : slot)); return; }
    if (change(placeCard(now, id, cards, aim ?? undefined))) { setAim(null); return; }
    if (now.every(Boolean)) { setSwap(id); return; }
    toast(isChampion(cards.get(id)) ? "Champions go in Hero or Wild" : "That card does not fit there");
  }, [cards, aim, change]);
  const swapFor = (slot: number) => { const next = swap === null ? null : swapIn([slots], 0, swap, slot, cards); if (!change(next?.[0] ?? null)) toast("That card does not fit there"); setSwap(null); };
  const press = (index: number) => {
    if (slots[index]) { change(slots.map((slot, at) => at === index ? null : slot)); setAim(null); return; }
    setAim(aim === index ? null : index); setTab("cards");
  };
  const turn = (index: number) => change(turnCard(slots, index, cards));

  const gaps = deck.length >= 4 && !full ? deckGaps(deck, cards) : [];
  const partners = useMemo(() => !full ? goesWellWith(shelves.all, deck, cards) : null, [shelves.all, deck, full, cards]);
  const all = useMemo(() => [...cards.values()], [cards]); const chosen = useMemo(() => new Set(deck.map((card) => card.id)), [deck]); const numbers = useMemo(() => cardNumbers(shelves.all), [shelves.all]);
  const only = useMemo(() => slotFilter(aim, () => setAim(null)), [aim]); const board = useBoardHeight();
  const near = useMemo(() => deck.length ? nearestDecks(shelves.all.filter((entry) => deckIdentity(entry.cards) !== deckIdentity(deck)), deck) : [], [shelves.all, deck]);
  const site: SiteDeck | null = full ? { ...toSiteDeck(deck, cards), ...(known.data ? { name: known.data.deck.name, stat: known.data.deck.stat } : {}) } : null;

  return <main className="page build">
    <header className="row spread bd-head"><h1 className="h1">Build</h1><BuildSwitch duel={false} /><span className="row">
      <button className="btn sm icon" aria-label="Undo" title="Undo" disabled={!past.length} onClick={undo}><Undo2 size={17} /></button>
      <button className="btn sm icon" aria-label="Clear" title="Clear" disabled={!deck.length} onClick={() => { change(emptySlots()); setAim(null); }}><RotateCcw size={16} /></button>
      <button className="btn sm icon" aria-label="Paste a deck" title="Paste a deck" onClick={() => setPasting(true)}><ClipboardPaste size={16} /></button>
    </span></header>
    <div className="bd-columns">
      <div className="bd-deck stack">
        <section className="panel bd-board" aria-label="Deck" ref={board}>
          <div className="bd-slots">{slots.map((card, index) => <Slot key={index} drag={String(index)} index={index} card={card} aimed={aim === index} owned={owned} target={target} onPress={press} onTurn={card && formsIn(cards.get(card.id), index).length > 2 ? turn : undefined} onDrop={(from, to) => { if (!change(swapSlots(slots, Number(from), to, cards))) toast("That card does not fit there"); }} />)}</div>
          <div className="bd-facts">
            <div className="stat"><b>{deck.length ? averageElixir(deck, cards).toFixed(1) : "0.0"}</b><span>Elixir</span></div>
            <div className="bd-type"><strong>{full && site ? site.name : deck.length ? archetypeOf(deck, cards) ?? "Mixed" : ""}</strong>
              {site?.stat ? <span className="small dim">{percent(site.stat.winRate)} wins · {compact(site.stat.games)} games</span> : <span className="small dim">{deck.length} / 8</span>}</div>
            <div className="bd-gaps">{gaps.map((gap) => { const { label, icon: Icon } = GAPS[gap]; return <button key={gap} className="bd-gap" aria-label={label} title={label} onClick={() => toast(label)}><Icon size={16} /></button>; })}</div>
          </div>
        </section>
        {site && <div className="bd-actions"><OpenInGame deck={site} /><SaveDeckButton deck={site} /><ShareButton path={`/deck/${site.key}`} image={`/og/deck/${site.key}.png`} title={site.name} /></div>}
        {site && <DeckFixes cards={deck} tag={me?.tag} owned={owned} target={target} rated={Boolean(site.stat)} onUse={(next) => { change(toSlots(next.cards, cards)); setAim(null); }} />}
        {partners && !partners.cards.length && shelves.loading && <div className="bd-partners-wait"><Skeleton height={130} /></div>}
        {partners && partners.cards.length > 0 && <section className={`stack bd-partners${deck.length ? "" : " is-start"}`}><div className="row spread"><h2 className="h2">{deck.length ? "Goes well with" : "Popular"}</h2><span className="small dim">{compact(partners.decks)} deck{partners.decks === 1 ? "" : "s"}{partners.games ? ` · ${compact(partners.games)} games` : ""}</span></div>
          <div className="bd-partner-row">{partners.cards.slice(0, 8).map(({ card, share }) => <button key={card.id} onClick={() => tap(card.id)} aria-label={`Add ${cards.get(card.id)?.name}`}><CardArt card={card} owned={owned} target={target} /><strong>{percent(share)}</strong></button>)}</div></section>}
      </div>
      <div className="bd-side stack">
        <div className="chips bd-tabs" role="group" aria-label="Show"><button className="chip" aria-pressed={tab === "cards"} onClick={() => setTab("cards")}>Cards</button><button className="chip" aria-pressed={tab === "decks"} onClick={() => setTab("decks")}>Similar decks</button></div>
        {tab === "cards" ? <CardBrowser cards={all} chosen={chosen} owned={owned} target={target} numbers={numbers} only={only} onTap={tap} />
          : !deck.length ? <Empty title="No cards picked"><button className="btn gold" onClick={() => setTab("cards")}>Pick cards</button><Link className="btn" to="/decks">Decks</Link></Empty>
            : shelves.error ? <Empty title={shelves.error.message}><button className="btn" onClick={shelves.retry}>Try again</button></Empty>
              : near.length ? <div className="stack">{near.map(({ deck: entry, shared }) => <NearDeck key={entry.key} deck={entry} shared={shared} chosen={deck} owned={owned} target={target} onUse={() => { change(toSlots(entry.cards, cards)); setAim(null); }} />)}</div>
                : shelves.loading ? <Skeleton height={130} count={3} /> : <Empty title="No similar decks"><button className="btn" onClick={() => setTab("cards")}>Cards</button></Empty>}
      </div>
    </div>
    {swap !== null && <SwapSheet id={swap} deck={slots} owned={owned} target={target} onClose={() => setSwap(null)} onSwap={swapFor} />}
    {pasting && <PasteSheet cards={cards} onClose={() => setPasting(false)} onDeck={(next) => { change(toSlots(next, cards)); setAim(null); setPasting(false); }} />}
  </main>;
}

function NearDeck({ deck, shared, chosen, owned, target, onUse }: { deck: SiteDeck; shared: number; chosen: readonly SiteCard[]; owned?: ReadonlyMap<number, OwnedCard>; target?: number; onUse: () => void }) {
  const have = new Set(chosen.map((card) => card.id));
  return <article className="panel bd-near"><div className="row spread"><Link to={`/deck/${deck.key}`} className="truncate"><strong>{deck.name}</strong></Link><span className="tag">{shared} / 8</span></div>
    <div className="deck">{deck.cards.map((card) => <span key={card.id} className={have.has(card.id) ? "bd-have" : "bd-lack"}><CardArt card={card} owned={owned} target={target} /></span>)}</div>
    <div className="row spread"><span className="small dim">{deck.elixir.toFixed(1)} elixir{deck.stat && deck.stat.games >= DECIDING_GAMES ? ` · ${percent(deck.stat.winRate)} wins · ${compact(deck.stat.games)} games` : ""}</span><button className="btn sm" onClick={onUse}>Use deck</button></div>
  </article>;
}
