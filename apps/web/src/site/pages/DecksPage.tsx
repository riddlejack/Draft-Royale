import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ban, Bookmark, Check, Dices, Hammer, Layers2, LayoutGrid, Lock, Medal, Plus, Search, Star, Trophy, Users, X, Zap, type LucideIcon } from "lucide-react";
import type { OwnedCard, PlayerDecks, ShelfPage, SiteDeck, SiteHome } from "@draft-royale/shared";
import { siteCardToken } from "@draft-royale/shared";
import { getJson, useApi } from "../api";
import { cardArt, elixirOf, useCards } from "../cards";
import { MultiMenu, OneMenu, SortMenu } from "../filters";
import { useMe, type Me } from "../me";
import { AddMe, useMine } from "../mine";
import { Link, navigate, tagPath, useSearch } from "../router";
import { ago, CardArt, compact, DeckTile, Empty, Failure, FitSteps, isFit, LevelStepper, Sheet, Skeleton } from "../ui";
import { CLEAR, ELIXIR, filtering, forMe, FORMS, GAMES, groupFor, modeGroups, readFilters, sift, SORTS, tally, writeFilters, type Filters, type GroupKey, type ModeGroup } from "./deck-filters";
import "./decks.css";

type Change = (change: Partial<Filters>) => void;
const page = (key: string) => `/api/site/decks/${encodeURIComponent(key)}`;

// Choosing a mode ----------------------------------------------------------------------------------------------------

const ICONS: Record<GroupKey, LucideIcon> = { all: LayoutGrid, ranked: Medal, ladder: Trophy, events: Zap, modes: Users, famous: Star };
const FIRST: Partial<Record<GroupKey, string>> = { all: "all", ranked: "ranked", ladder: "ladder", modes: "2v2", famous: "classics" };
/** Two levels, always in the same place: what kind of play, then which league, trophies, event or list. The filters come along. */
function Modes({ groups, group, current, query }: { groups: readonly ModeGroup[]; group: GroupKey; current: string; query: string }) {
  const bar = useRef<HTMLElement>(null); const choices = groups.find(({ key }) => key === group)!.choices;
  // Fetched as the finger lands, so most lists are there when it lifts.
  const link = (key: string) => ({ to: `/decks/${key}${query}`, onPointerDown: () => { void getJson<ShelfPage>(page(key)).catch(() => undefined); } });
  useLayoutEffect(() => { const row = bar.current; const chip = row?.querySelector<HTMLElement>("[aria-current=page]"); if (row && chip) row.scrollLeft = chip.offsetLeft - row.clientWidth / 2 + chip.offsetWidth / 2; }, [current, choices.length]);
  return <div className="deck-modes">
    <nav className="mode-tabs" aria-label="Mode">{groups.map(({ key, label, choices: own }) => {
      const Icon = ICONS[key]; const to = own[0]?.key ?? FIRST[key]; const inside = <><Icon size={18} />{label}</>;
      return to ? <Link key={key} {...link(to)} aria-current={key === group ? "page" : undefined}>{inside}</Link> : <span key={key}>{inside}</span>;
    })}</nav>
    {group !== "all" && !groups.some((entry) => entry.choices.length) && <div className="mode-wait" />}
    {choices.length > 1 && <div className="mode-pick"><OneMenu label={groups.find(({ key }) => key === group)!.label} value={current} onChange={(key) => navigate(link(key).to, { keepScroll: true })} choices={choices.map(({ key, label, live }) => ({ value: key, label, ...(live ? { icon: <span className="live-dot" /> } : {}) }))} /></div>}
    {choices.length > 1 && <nav className="chips" aria-label={groups.find(({ key }) => key === group)!.label} ref={bar}>{choices.map(({ key, label, live }) => <Link key={key} className="chip" {...link(key)} aria-current={key === current ? "page" : undefined}>{live && <span className="live-dot" />}{label}</Link>)}</nav>}
  </div>;
}

// Filters ------------------------------------------------------------------------------------------------------------

const FilterBar = memo(function FilterBar({ decks, filters, set, champions }: { decks: readonly SiteDeck[]; filters: Filters; set: Change; champions: ReadonlySet<number> }) {
  const [open, setOpen] = useState(false); const counts = useMemo(() => tally(decks, filters, champions), [decks, filters, champions]);
  const picked = [...filters.with.map((id) => [id, true] as const), ...filters.without.map((id) => [id, false] as const)];
  const drop = (id: number) => set({ with: filters.with.filter((entry) => entry !== id), without: filters.without.filter((entry) => entry !== id) });
  return <div className="chips filters">
    <button className="chip mine-chip" role="switch" aria-checked={Boolean(filters.mine)} onClick={() => set({ mine: filters.mine ? "" : "auto", ...(filters.mine && filters.sort === "fit" && { sort: "best", direction: "desc" }) })}>My cards<i /></button>
    <button className={`chip${picked.length ? " on" : ""}`} onClick={() => setOpen(true)}><Plus size={16} />Cards</button>
    {picked.map(([id, wanted]) => <button key={id} className={`picked${wanted ? "" : " out"}`} onClick={() => drop(id)} aria-label={wanted ? "Remove required card" : "Remove excluded card"}><CardArt card={{ id, form: "base" }} /><i>{wanted ? <Check /> : <X />}</i></button>)}
    <MultiMenu label="Deck type" value={filters.types} onChange={(types) => set({ types })} choices={counts.types.map(([type, count]) => ({ value: type, label: type, count }))} />
    <OneMenu label="Elixir" none="Any elixir" value={filters.elixir ? String(filters.elixir) : ""} onChange={(value) => set({ elixir: Number(value) })} choices={ELIXIR.map(([label], index) => ({ value: String(index + 1), label, count: counts.elixir[index]! }))} />
    <MultiMenu label="Evo & hero" value={filters.forms} onChange={(next) => set({ forms: next.at(-1) === "none" ? ["none"] : next.filter((form) => form !== "none") })} choices={counts.forms.map(([form, count]) => ({ value: form, label: FORMS[form], count }))} />
    <OneMenu label="Games" none="Any number" value={filters.games ? String(filters.games) : ""} onChange={(value) => set({ games: Number(value) })} choices={GAMES.map((least, index) => ({ value: String(least), label: `${least.toLocaleString("en")}+ games`, count: counts.games[index]! }))} />
    {filtering(filters) > 0 && <button className="chip" onClick={() => set(CLEAR)}><X size={16} />Clear</button>}
    {open && <CardPicker filters={filters} set={set} onClose={() => setOpen(false)} />}
  </div>;
});
function CardPicker({ filters, set, onClose }: { filters: Filters; set: Change; onClose: () => void }) {
  const cards = useCards(); const [wanted, setWanted] = useState(true); const [text, setText] = useState("");
  const list = useMemo(() => [...cards.values()].sort((a, b) => (elixirOf(a) ?? 99) - (elixirOf(b) ?? 99) || a.name.localeCompare(b.name)), [cards]);
  const shown = list.filter((card) => card.name.toLowerCase().replace(/[^a-z]/g, "").includes(text.toLowerCase().replace(/[^a-z]/g, "")));
  const tap = (id: number) => {
    const mine = wanted ? filters.with : filters.without; const strip = (from: number[]) => from.filter((entry) => entry !== id);
    const next = mine.includes(id) ? strip(mine) : [...mine, id];
    set(wanted ? { with: next.slice(-8), without: strip(filters.without) } : { without: next, with: strip(filters.with) });
  };
  return <Sheet title="Cards" onClose={onClose}>
    <div className="picker-top"><div className="seg" role="group" aria-label="Filter"><button aria-pressed={wanted} onClick={() => setWanted(true)}><Check size={16} />Include{filters.with.length > 0 && ` ${filters.with.length}`}</button><button aria-pressed={!wanted} onClick={() => setWanted(false)}><Ban size={15} />Exclude{filters.without.length > 0 && ` ${filters.without.length}`}</button></div>
      <label className="find"><Search size={17} /><input value={text} onChange={(event) => setText(event.target.value)} placeholder="Find a card" aria-label="Find a card" /></label></div>
    <div className="picker">{shown.map((card) => { const state = filters.with.includes(card.id) ? "in" : filters.without.includes(card.id) ? "out" : ""; return <button key={card.id} className={state} aria-pressed={Boolean(state)} aria-label={card.name} title={card.name} onClick={() => tap(card.id)}><span className="card"><img src={cardArt(card)} alt="" loading="lazy" /></span>{state && <i>{state === "in" ? <Check /> : <X />}</i>}</button>; })}{!shown.length && <p className="dim">No card by that name</p>}</div>
    <button className="btn gold big picker-done" onClick={onClose}>Done</button>
  </Sheet>;
}

/** What "My cards" shows: a way to add a player, or the choice between what can be played now and what nearly can. */
function MineBar({ me, error, retry, counts, view, set }: { me: Me | null; error: Error | null; retry: () => void; counts: Record<"ready" | "close", number> | null; view: "ready" | "close"; set: Change }) {
  if (!me) return <section className="panel mine-add"><p>See the decks your card levels can play.</p><AddMe /></section>;
  if (error) return <Empty title={error.message}><button className="btn" onClick={retry}>Try again</button><Link className="btn" to="/me">Change player</Link></Empty>;
  return <div className="seg mine-seg" role="group" aria-label={`Decks for ${me.name}`}>
    {(["ready", "close"] as const).map((key) => <button key={key} aria-pressed={view === key} onClick={() => set({ mine: key })}>{key === "ready" ? "Ready to play" : "Almost there"}{counts && <small>{counts[key]}</small>}</button>)}
  </div>;
}

// The list -----------------------------------------------------------------------------------------------------------

/* Leaving for a deck notes the place on this history entry, so Back finds it. The list only exists once its data is in, so the browser cannot. */
interface Place { y: number; shown: number }
const placed = () => (window.history.state as { decks?: Place } | null)?.decks;
/** Tiles drawn at once after a filter changes: a phone screen and a half. The rest follow as they come near. */
const FIRST_TILES = 6;
const STEP = 12;
const Tile = memo(function Tile({ deck, owned, target }: { deck: SiteDeck; owned?: ReadonlyMap<number, OwnedCard>; target?: number }) {
  return <DeckTile deck={deck} owned={owned} target={target} extra={isFit(deck) && deck.status !== "ready" && <FitSteps deck={deck} limit={deck.status === "far" ? 3 : 5} />} />;
});
const DeckList = memo(function DeckList({ decks, place, owned, target, onEnd }: { decks: readonly SiteDeck[]; /** Another list starts from its top again. */ place: string; owned?: ReadonlyMap<number, OwnedCard>; target?: number; onEnd: () => void }) {
  const end = useRef<HTMLDivElement>(null); const [state, setState] = useState(() => ({ place, shown: placed()?.shown ?? FIRST_TILES })); const shown = state.place === place ? state.shown : FIRST_TILES; const total = decks.length;
  useLayoutEffect(() => { const back = placed(); if (back) window.scrollTo(0, back.y); }, []);
  useEffect(() => {
    if (shown >= total) onEnd();
    const note = () => window.history.replaceState({ decks: { y: window.scrollY, shown } satisfies Place }, "");
    const watcher = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) setState({ place, shown: shown + STEP }); }, { rootMargin: "900px" });
    if (end.current) watcher.observe(end.current);
    document.addEventListener("click", note, true);
    return () => { watcher.disconnect(); document.removeEventListener("click", note, true); };
  }, [place, shown, total, onEnd]);
  return <><div className="deck-list">{decks.slice(0, shown).map((deck) => <Tile key={deck.key} deck={deck} owned={owned} target={target} />)}</div>{shown < total && <div ref={end} aria-hidden="true" />}</>;
});

function Upgrades({ list, filters, set }: { list: PlayerDecks["upgrades"]; filters: Filters; set: Change }) {
  return <section className="stack"><h2 className="h2">Best upgrades</h2><div className="ups">{list.map(({ card, from, to, decks: opens }) => <button key={siteCardToken(card)} className={card.form === "base" ? undefined : `is-${card.form}`} aria-pressed={filters.with.includes(card.id)} onClick={() => set({ with: filters.with.includes(card.id) ? [] : [card.id] })}><CardArt card={card} />{card.form === "base" ? <b>{from} <em>→</em> {to}</b> : <b className="unlock"><Lock size={13} />{card.form === "hero" ? "Hero" : "Evo"}</b>}<span>+{opens} {opens === 1 ? "deck" : "decks"}</span></button>)}</div></section>;
}

function Decks({ id, filters, set, me }: { id: string; filters: Filters; set: Change; me: Me | null }) {
  const cards = useCards(); const champions = useMemo(() => new Set([...cards.values()].filter((card) => card.rarity === "champion").map((card) => card.id)), [cards]);
  const { mine, error: mineError, retry: mineRetry } = useMine(); const on = Boolean(filters.mine && me);
  // For every mode at once the server also finds decks for small collections, which no list of popular decks has.
  const own = on && id === "all"; const chosen = useApi<PlayerDecks>(own && mine && me ? `/api/players/${tagPath(me.tag)}/decks?target=${mine.target}` : null); const last = useRef(chosen.data); if (chosen.data) last.current = chosen.data;
  const suggested = own ? chosen.data ?? (last.current && mine ? last.current : null) : null;
  // The first page is enough to look at; a filter or the end of it brings the rest.
  const [wanted, setWanted] = useState(() => (placed()?.shown ?? 0) > 72); const want = useCallback(() => setWanted(true), []);
  const first = useApi<ShelfPage>(own ? null : page(id)); const more = first.data && first.data.shelf.count > first.data.decks.length;
  const rest = useApi<ShelfPage>(more && (wanted || on || writeFilters({ ...filters, mine: "" }) !== "") ? `${page(id)}?all=1` : null);
  const shelf = first.data?.shelf; const levels = shelf?.levelsMatter ?? true; const start = first.data?.decks; const all = rest.data?.decks;
  // The decks already on the page stay the same objects, so their tiles are not drawn again when the rest arrive.
  const listed = useMemo(() => start && all?.[start.length - 1]?.key === start.at(-1)?.key ? [...start, ...all!.slice(start.length)] : all ?? start, [start, all]);
  const loaded: readonly SiteDeck[] | undefined = own ? suggested?.decks : listed;
  const fit = on ? mine?.fit : undefined; const fits = useMemo(() => fit && loaded ? forMe(loaded, (deck) => fit(deck, levels)) : null, [fit, loaded, levels]);
  const view = filters.mine === "ready" || filters.mine === "close" ? filters.mine : fits && !fits.ready.length ? "close" : "ready";
  const from = on ? fits?.[view] : loaded; const decks = useMemo(() => from && sift(from, filters, champions), [from, filters, champions]);
  const counts = useMemo(() => fits && { ready: sift(fits.ready, filters, champions).length, close: sift(fits.close, filters, champions).length }, [fits, filters, champions]);
  // While the next list loads the last one stays, dimmed, so the page does not jump.
  const held = useRef<SiteDeck[] | null>(null); if (decks) held.current = decks; const shown = decks ?? held.current;
  const error = own ? chosen.error : first.error; const whole = !on && !filtering(filters); const total = whole && shelf ? shelf.count : decks?.length ?? 0;
  const place = `${id}${writeFilters(filters)}`;
  if (error?.status === 404 && !own) return <Empty title={/^event-/.test(id) ? "This event is over" : "No decks here yet"}><Link className="btn gold" to="/decks/all">All decks</Link></Empty>;
  return <>
    <div className="decks-tools" onPointerDownCapture={want} onFocusCapture={want}><FilterBar decks={from ?? NONE} filters={filters} set={set} champions={champions} /></div>
    {filters.mine && <MineBar me={me} error={mineError} retry={mineRetry} counts={counts} view={view} set={set} />}
    {own && view === "close" && !mineError && !chosen.error && (!suggested ? <Skeleton height={190} /> : suggested.upgrades.length > 0 && <Upgrades list={suggested.upgrades} filters={filters} set={set} />)}
    {error ? <Failure error={error} retry={own ? chosen.retry : first.retry} /> : on && mineError ? null : <>
      <div className="list-head">{on ? levels ? mine ? <LevelStepper value={mine.target} onChange={mine.setTarget} /> : <p /> : <p>Fixed levels, so you only need the cards</p>
        : <p>{decks ? <><b>{total}{!whole && loaded ? ` of ${loaded.length}` : ""} {total === 1 && whole ? "deck" : "decks"}</b>{whole && shelf && shelf.games > 0 && <span>{compact(shelf.games)} games{shelf.days ? ` in ${shelf.days} days` : ""}</span>}{!levels && <span>Fixed levels</span>}{shelf?.updatedAt && <span className="wide-only">updated {ago(shelf.updatedAt)}</span>}</> : <b>Loading</b>}</p>}
        <SortMenu choices={on ? SORTS : SORTS.filter(({ value }) => value !== "fit")} value={filters.sort} direction={filters.direction} onChange={(sort, direction) => { want(); set({ sort, direction }); }} /></div>
      {!shown ? <div className="deck-list"><Skeleton height={226} count={6} /></div>
        : shown.length ? <div className={decks ? "list" : "list is-old"} aria-busy={!decks}><DeckList decks={shown} place={place} owned={on ? mine?.owned : undefined} target={on && levels ? mine?.target : undefined} onEnd={want} /></div>
        : filtering(filters) ? <Empty title="No decks match"><button className="btn" onClick={() => set(CLEAR)}>Clear filters</button></Empty>
        : on ? <Empty title={view === "ready" ? "Nothing ready to play here" : "Nothing here is close"}>{view === "ready" && counts!.close > 0 && <button className="btn gold" onClick={() => set({ mine: "close" })}>Almost there: {counts!.close}</button>}{id !== "all" && <Link className="btn" to="/decks/all?mine=on">All modes</Link>}</Empty>
        : <Empty title="No decks yet"><Link className="btn gold" to="/decks/ranked">Ranked decks</Link></Empty>}
    </>}
  </>;
}
const NONE: readonly SiteDeck[] = [];

function Tool({ to, icon, label }: { to: string; icon: ReactNode; label: string }) { return <Link to={to}>{icon}{label}</Link>; }
export default function DecksPage({ shelf }: { shelf?: string }) {
  const me = useMe(); const search = useSearch(); const { data } = useApi<SiteHome>("/api/site/home"); const groups = useMemo(() => modeGroups(data?.shelves ?? []), [data]);
  // "/decks" and the old "For you" address are the same thing: every mode, for your own cards.
  const mineFirst = shelf === "for-you" || (!shelf && me !== null); const id = mineFirst ? "all" : shelf && shelf !== "top" ? shelf : "ranked";
  const filters = useMemo(() => { const read = readFilters(search); return mineFirst && !read.mine ? { ...read, mine: "auto" as const } : read; }, [search, mineFirst]);
  const set = useCallback<Change>((change) => navigate(`/decks/${id}${writeFilters({ ...filters, ...change })}`, { replace: true, keepScroll: true }), [id, filters]);
  const duel = shelf === "duel"; useEffect(() => { if (duel) navigate("/build/duel", { replace: true }); }, [duel]);
  const group = groupFor(id, groups); const choices = groups.find(({ key }) => key === group)!.choices;
  // An address from before some leagues were joined still marks the right one.
  const { data: open } = useApi<ShelfPage>(!duel && id !== "all" && data && !choices.some(({ key }) => key === id) ? page(id) : null);
  if (duel) return <main className="page"><Skeleton height={180} count={3} /></main>;
  return <main className="page decks">
    <div className="decks-top"><h1 className="h1">Decks</h1><nav className="tools" aria-label="Deck tools">
      <Tool to="/roulette" icon={<Dices size={20} />} label="Roulette" /><Tool to="/build" icon={<Hammer size={20} />} label="Build" /><Tool to="/build/duel" icon={<Layers2 size={20} />} label="Duel decks" /><Tool to="/saved" icon={<Bookmark size={20} />} label="Saved" />
    </nav></div>
    <Modes groups={groups} group={group} current={open?.shelf.key ?? id} query={writeFilters(filters)} />
    <Decks id={id} filters={filters} set={set} me={me} />
  </main>;
}
