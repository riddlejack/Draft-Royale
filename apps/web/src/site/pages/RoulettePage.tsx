import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { ChevronRight, Lock, LockOpen, RotateCw, Scale, Swords, UserRound, Users, Volume2, VolumeX } from "lucide-react";
import type { PlayerPage, SiteCard, SiteDeck } from "@draft-royale/shared";
import { parseDeckKey, siteDeckKey, targetLevel } from "@draft-royale/shared";
import { storage } from "../../arena/client";
import { deckIdentity, filled, SLOT_LABELS, toSiteDeck, toSlots, type Slots } from "../../arena/decks/deckForms";
import { drawBlur, runSpin, type ReelParts } from "../../arena/decks/reels";
import { aroundLocks, isPrize, payout, pick, playableDecks, randomDeck, respinCard, type Payout } from "../../arena/decks/roulette";
import { SaveDeckButton } from "../../arena/decks/SaveDeckButton";
import { useShelfDecks } from "../../arena/decks/useShelfDecks";
import { play, useSound } from "../../lib/sound";
import { useApi } from "../api";
import { cardArt, cardName, gameLink, useCards } from "../cards";
import { OneMenu, type Choice } from "../filters";
import { useMe } from "../me";
import { claimPlayer } from "../mine";
import { Link, navigate, tagPath, useSearch } from "../router";
import { compact, DeckCards, ownedMap, percent, PlayerSearch, ShareButton, Sheet, toast } from "../ui";
import "./roulette.css";

interface Past { key: string; name: string }
interface Cell { id: string; src: string }
/** The three cards a still reel shows are its first three cells, with the deck's card in the middle. */
interface Reels { turn: number; deck: SiteCard[]; cells: Cell[][]; moving: boolean[] }
type Phase = "idle" | "spinning" | "done";
const RANDOM = "random"; const EIGHT = [0, 1, 2, 3, 4, 5, 6, 7];
/** What the reels show before the first spin. */
const RESTING = ["princess", "mega-knight-ev1", "goblin-barrel", "pekka", "hog-rider", "wizard-ev1", "balloon", "fireball", "electro-wizard", "knight-ev1"].map((key) => `/assets/placeholder-card.svg#${key}`);
const resting = EIGHT.map((reel) => [0, 1, 2].map((row): Cell => ({ id: `rest-${row}`, src: RESTING[(reel * 3 + row * 4) % RESTING.length]! })));
const PAPER = "#efe3c8";
/** The deck on the machine when the page was last open, so coming back does not spin it again. */
let parked = "";
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const buzz = (length: number | number[]) => { if (matchMedia("(pointer: coarse)").matches) navigator.vibrate?.(length); };
const picture = (src: string) => { const image = new Image(); image.src = src; return image; };

export default function RoulettePage() {
  const cards = useCards(); const me = useMe(); const search = useSearch(); const shelves = useShelfDecks(); const [sound, toggleSound] = useSound();
  const player = useApi<PlayerPage>(me ? `/api/players/${tagPath(me.tag)}` : null);
  const [source, setSource] = useState(() => storage.get("roulette-source", "all")); const [asking, setAsking] = useState(false);
  const [mine, setMine] = useState(() => storage.get("roulette-mine", false)); const [balanced, setBalanced] = useState(() => storage.get("roulette-balanced", true));
  const [recent, setRecent] = useState<Past[]>(() => storage.get<Past[]>("roulette-recent", []));
  const [reels, setReels] = useState<Reels>({ turn: 0, deck: [], cells: resting, moving: [] });
  const [phase, setPhase] = useState<Phase>("idle"); const [won, setWon] = useState<Payout>("small"); const [locks, setLocks] = useState<ReadonlySet<number>>(new Set());
  const spinning = phase === "spinning"; const done = phase === "done";
  const keep = <T,>(key: string, set: (value: T) => void) => (value: T) => { set(value); storage.set(`roulette-${key}`, value); };

  const owned = useMemo(() => mine ? ownedMap(player.data?.player.cards) : undefined, [mine, player.data]);
  const target = useMemo(() => targetLevel(player.data?.player.cards ?? []), [player.data]);
  const known = useMemo(() => new Map(shelves.all.map((deck) => [deckIdentity(deck.cards), deck])), [shelves.all]);
  const sources = useMemo(() => {
    const count = (key: string) => shelves.pages.get(key)?.decks.length;
    const group = (section: string, list: typeof shelves.shelves) => list.map((shelf, index): Choice<string> => ({ value: shelf.key, label: shelf.label, count: count(shelf.key), icon: shelf.live && shelf.kind === "event" ? <i className="live-dot" /> : undefined, section: index ? undefined : section }));
    const of = (test: (kind: string, live: boolean) => boolean) => shelves.shelves.filter((shelf) => test(shelf.kind, shelf.live) && count(shelf.key) !== 0);
    return [{ value: "all", label: "All decks", count: shelves.all.length || undefined }, { value: RANDOM, label: "8 random cards" }, ...group("Live now", of((kind, live) => kind === "event" && live)), ...group("Modes", of((kind) => kind === "meta")), ...group("Winners", of((kind) => kind === "challenge")), ...group("More", of((kind) => kind === "classic"))] satisfies Choice<string>[];
  }, [shelves.shelves, shelves.pages, shelves.all]);
  const chosen = sources.some((entry) => entry.value === source) ? source : shelves.loading ? source : "all"; const random = chosen === RANDOM;
  const pool = useMemo(() => {
    if (random) return [];
    const list = (chosen === "all" ? shelves.all : shelves.pages.get(chosen)?.decks ?? []).filter((deck) => deck.cards.every((card) => cards.has(card.id))).map((deck) => ({ ...deck, cards: filled(toSlots(deck.cards, cards)) }));
    return owned ? playableDecks(list, owned, target, shelves.pages.get(chosen)?.shelf.levelsMatter ?? true) : list;
  }, [random, chosen, shelves.all, shelves.pages, cards, owned, target]);
  const locked: Slots = useMemo(() => reels.deck.map((card, index) => locks.has(index) ? card : null), [reels.deck, locks]);
  const matching = useMemo(() => locks.size ? pool.flatMap((deck) => { const fitted = aroundLocks(deck.cards, locked, cards); return fitted ? [fitted] : []; }) : pool.map((deck) => deck.cards), [pool, locked, locks, cards]);

  const deck = useMemo<SiteDeck | null>(() => {
    if (reels.deck.length !== 8) return null;
    const match = known.get(deckIdentity(reels.deck));
    return match ? { ...match, cards: reels.deck } : toSiteDeck(reels.deck, cards);
  }, [reels.deck, known, cards]);

  // ---- The machine
  const machine = useRef<HTMLElement>(null); const roots = useRef<(HTMLElement | null)[]>([]); const run = useRef<ReturnType<typeof runSpin> | null>(null); const rested = useRef(0); const asked = useRef("");
  /** Cards that pass by. A small set, loaded once, so a spin never waits for art nobody will read. */
  const passing = useMemo(() => { const all = [...cards.values()].flatMap((card) => card.forms.map((form) => form.asset)); const set = new Set<string>(); while (set.size < Math.min(16, all.length)) set.add(pick(all)!); return [...set]; }, [cards]);
  useEffect(() => {
    if (!passing.length) return;
    let live = true; let tall = 0; const images = passing.map(picture);
    const paint = () => { const size = roots.current[0]?.querySelector(".rl-cell")?.getBoundingClientRect(); if (!live || !size || Math.abs(size.height - tall) < 1) return; tall = size.height; roots.current.forEach((root, index) => setTimeout(() => { const canvas = root?.querySelector("canvas"); if (live && canvas) drawBlur(canvas, [...images.slice(index * 5 % images.length), ...images], size.width, size.height, PAPER); }, index * 20)); };
    void Promise.allSettled(images.map((image) => image.decode())).then(paint); addEventListener("resize", paint);
    return () => { live = false; removeEventListener("resize", paint); };
  }, [passing]);

  const start = useCallback((next: SiteCard[], still: (index: number) => boolean = () => false) => {
    setPhase("spinning");
    setReels((now) => {
      const turn = now.turn + 1; const moving = EIGHT.map((index) => !still(index)); const prizes = next.map((card) => isPrize(card, cards));
      return { turn, deck: next, moving, cells: now.cells.map((cells, index) => {
        if (!moving[index]) return cells;
        const src = cardArt(cards.get(next[index]!.id), next[index]!.form); const others = passing.filter((entry) => entry !== src);
        const cell = (at: number, art = pick(others) ?? src): Cell => ({ id: `${turn}-${at}`, src: art });
        return [cell(0), cell(1, src), ...Array.from({ length: prizes[index] ? 6 : 3 }, (_, at) => cell(at + 2)), ...cells.slice(0, 3)];
      }) };
    });
  }, [cards, passing]);

  const finish = useRef((_deck: SiteCard[]) => undefined as void);
  finish.current = (next) => {
    const key = siteDeckKey(next); const match = known.get(deckIdentity(next)); const name = match?.name ?? toSiteDeck(next, cards).name; const won = payout(next, cards, match?.stat?.winRate);
    parked = key; asked.current = key; rested.current = performance.now(); setPhase("done"); setWon(won); play(`pay-${won}`); buzz(won === "big" ? [30, 50, 30, 50, 60] : 24);
    if (!calm()) requestAnimationFrame(() => celebrate(machine.current, won));
    navigate(`/roulette?deck=${key}`, { replace: true, keepScroll: true });
    setRecent((now) => { const list = [{ key, name }, ...now.filter((entry) => entry.key !== key)].slice(0, 6); storage.set("roulette-recent", list); return list; });
  };

  useLayoutEffect(() => {
    if (!reels.turn || !reels.moving.length) return;
    const { deck: next, moving, cells } = reels; const prizes = next.map((card) => isPrize(card, cards)); let found = 0;
    const ready = Promise.race([Promise.allSettled(next.map((card) => picture(cardArt(cards.get(card.id), card.form)).decode())), new Promise((stop) => setTimeout(stop, 2500))]);
    const roots8 = roots.current; roots8.forEach((root, index) => { if (root && moving[index]) delete root.dataset.lit; });
    const lit = (index: number) => { const root = roots8[index]; if (root) root.dataset.lit = next[index]!.form !== "base" ? next[index]!.form : prizes[index] ? cards.get(next[index]!.id)!.rarity : "base"; };
    if (calm()) { const timer = setTimeout(() => { EIGHT.forEach(lit); finish.current(next); }, 250); return () => clearTimeout(timer); }
    let hum = play("reels", { loop: true }); const box = machine.current;
    const parts = roots8.map((root, index): ReelParts | null => root && moving[index] ? { root, track: root.querySelector<HTMLElement>(".rl-track")!, blur: root.querySelector<HTMLElement>(".rl-blur")!, loop: root.querySelector("canvas")!, cells: cells[index]!.length } : null);
    const spin = runSpin(parts, prizes, ready, {
      stop: (index, last) => {
        lit(index); if (last) { hum(); delete box?.dataset.wait; }
        play("stop", { rate: 0.94 + index * 0.02, pan: (index % 4 - 1.5) * 0.3, volume: last ? 1 : 0.72 });
        if (prizes[index]) play("shine", { rate: 2 ** (Math.min(4, found++) * 2 / 12), volume: 0.8 }); buzz(last ? 20 : 8);
      },
      wait: () => { hum(); hum = play("reels", { loop: true, rate: 1.26, volume: 1.3 }); play("rise"); if (box) box.dataset.wait = "on"; },
      pass: () => play("tick", { rate: 1.2, volume: 1.3 }),
      done: () => { run.current = null; finish.current(next); },
    });
    run.current = spin;
    return () => { hum(); spin.cancel(); run.current = null; delete box?.dataset.wait; };
  }, [reels.turn]);

  const waiting = !cards.size || (mine && Boolean(me) && player.loading); const full = locks.size === 8;
  const options = { cards, owned, target, balanced };
  const spin = () => {
    if (run.current) { run.current.skip(); return; }
    // A second tap meant for "stop" must not throw the result away.
    if (spinning || waiting || full || performance.now() - rested.current < 350) return;
    const now = reels.deck.length ? deckIdentity(reels.deck) : "";
    const fresh = matching.filter((entry) => deckIdentity(entry) !== now);
    const next = pick(fresh) ?? randomDeck({ ...options, locked, avoid: new Set(reels.deck.filter((_, index) => !locks.has(index)).map((card) => card.id)) });
    play("lever-up"); start(next, (index) => locks.has(index));
  };
  const spinOne = useRef((_index: number) => undefined as void);
  spinOne.current = (index) => { if (done && performance.now() - rested.current > 350) { play("lever-up", { volume: 0.7 }); start(respinCard(reels.deck, index, pool, options), (slot) => slot !== index); } };
  const again = useCallback((index: number) => spinOne.current(index), []);
  const hold = useCallback((index: number) => setLocks((now) => { const next = new Set(now); if (next.delete(index)) play("unlock"); else { next.add(index); play("lock"); } return next; }), []);
  const show = (key: string) => { const next = parseDeckKey(key); if (next && !spinning) { setLocks(new Set()); play("lever-up"); start(next); machine.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); } };

  // A link to this page spins, then lands on the deck it was sent with.
  const wanted = new URLSearchParams(search).get("deck") ?? "";
  useEffect(() => {
    const next = parseDeckKey(wanted);
    if (!next || !cards.size || spinning || asked.current === wanted || (reels.deck.length && siteDeckKey(reels.deck) === wanted)) return;
    asked.current = wanted; if (parked !== wanted) { start(next); return; }
    setReels((now) => ({ turn: now.turn, deck: next, moving: [], cells: now.cells.map((cells, index) => [cells[0]!, { id: "parked", src: cardArt(cards.get(next[index]!.id), next[index]!.form) }, cells[2]!]) })); setPhase("done");
    next.forEach((card, index) => { const root = roots.current[index]; if (root) root.dataset.lit = card.form !== "base" ? card.form : isPrize(card, cards) ? cards.get(card.id)!.rarity : "base"; });
  }, [wanted, cards.size]);

  const link = done && deck ? gameLink(deck) : ""; const count = locks.size && !random ? matching.length : pool.length;
  const others = recent.filter((entry) => !deck || entry.key !== siteDeckKey(deck.cards)).slice(0, 4);
  return <main className="page roulette">
    <div className="rl-controls">
      <OneMenu label="Decks" choices={sources} value={chosen} onChange={(value) => keep("source", setSource)(value || "all")} />
      <button className="chip" aria-pressed={mine && Boolean(me)} onClick={() => me ? keep("mine", setMine)(!mine) : setAsking(true)}><UserRound size={16} />My cards</button>
      {random && <button className="chip" aria-pressed={balanced} onClick={() => keep("balanced", setBalanced)(!balanced)}><Scale size={16} />Balanced</button>}
      {shelves.error && !random && <button className="chip" onClick={shelves.retry}><RotateCw size={16} />Retry</button>}
    </div>
    {mine && me && player.error && <p className="small loss" role="alert">{player.error.message} <button className="rl-retry" onClick={player.retry}>Retry</button></p>}

    <section ref={machine} className={`rl-machine is-${phase}${done ? ` pays-${won}` : ""}`} aria-label="Slot machine" onPointerDown={() => run.current?.skip()}>
      <div className="rl-cab">
        <div className="rl-sign"><h1>Roulette</h1><strong aria-hidden="true">Jackpot</strong><button className="rl-sound" aria-pressed={sound} aria-label="Sound" onClick={toggleSound}>{sound ? <Volume2 size={19} /> : <VolumeX size={19} />}</button></div>
        <div className="rl-glass"><div className="rl-bulbs" aria-hidden="true"><i /><i /><i /></div>
          <div className="rl-reels">{EIGHT.map((index) => {
            const card = reels.deck[index]; const level = card && owned?.get(card.id)?.level;
            return <Reel key={index} index={index} cells={reels.cells[index]!} name={card ? cardName(cards.get(card.id), card.form) : ""} level={done && level ? level : 0} held={locks.has(index)} ready={done} roots={roots} onHold={hold} onAgain={again} />;
          })}</div>
        </div>
        <div className="rl-display" aria-live="polite">
          {done && deck ? <Link to={`/deck/${deck.key}`} className="rl-title"><span><b className={`truncate${deck.name.length > 24 ? " is-long" : ""}`}>{deck.name}</b><small>{deck.elixir.toFixed(1)} elixir{deck.stat ? ` · ${percent(deck.stat.winRate)} wins · ${compact(deck.stat.games)} games` : ""}</small></span><ChevronRight size={20} /></Link>
            : spinning ? <span className="rl-chase" aria-label="Spinning"><i /><i /><i /></span> : <span className="rl-ready">{random ? "8 random cards" : count ? `${compact(count)} deck${count === 1 ? "" : "s"}` : shelves.loading ? "" : "8 random cards"}</span>}
        </div>
        <button className="rl-spin" onPointerDown={() => { if (!spinning && !waiting && !full) play("lever"); }} onClick={spin} disabled={!spinning && (waiting || full)}><span>{spinning ? "Stop" : locks.size && !full ? `Spin ${8 - locks.size}` : full ? "All held" : "Spin"}</span></button>
      </div>
      <Lever disabled={spinning || waiting || full} onPull={spin} />
    </section>

    <Actions deck={deck} link={link} ready={done} />
    <Recent list={others} busy={spinning} onShow={show} />
    {asking && <Sheet title="Your player" onClose={() => setAsking(false)}><PlayerSearch autoFocus action="Add" onPick={async (found) => { await claimPlayer(found); keep("mine", setMine)(true); setAsking(false); }} /></Sheet>}
  </main>;
}

interface ReelProps { index: number; cells: Cell[]; name: string; level: number; held: boolean; ready: boolean; roots: { current: (HTMLElement | null)[] }; onHold: (index: number) => void; onAgain: (index: number) => void }
/** One reel. While it turns, runSpin moves its layers and React stays out of the way. */
const Reel = memo(function Reel({ index, cells, name, level, held, ready, roots, onHold, onAgain }: ReelProps) {
  return <div className={`rl-slot${held ? " is-held" : ""}`} ref={(node) => { roots.current[index] = node; }}>
    <button className="rl-window" disabled={!ready || held} aria-label={ready ? `Spin ${name} again` : name} onClick={() => onAgain(index)}>
      <span className="rl-track">{cells.map((cell) => <span className="rl-cell" key={cell.id}><img src={cell.src} alt="" draggable={false} decoding="sync" /></span>)}</span>
      <span className="rl-blur"><canvas /></span>
      <span className="rl-shade" /><span className="rl-lit" />
      {level > 0 && <span className="rl-level">{level}</span>}<RotateCw className="rl-again" size={13} strokeWidth={3} />
    </button>
    {index < 3 && <span className={`rl-kind is-${index}`}>{SLOT_LABELS[index]}</span>}
    <button className="rl-hold" aria-pressed={held} aria-label={`Hold ${name}`} disabled={!ready} onClick={() => onHold(index)}>{held ? <Lock size={14} strokeWidth={2.6} /> : <LockOpen size={14} strokeWidth={2.6} />}{held ? "Held" : "Hold"}</button>
  </div>;
});

/** The arm on wide screens. Click it, or drag the ball down and let go. */
function Lever({ disabled, onPull }: { disabled: boolean; onPull: () => void }) {
  const arm = useRef<HTMLSpanElement>(null); const ball = useRef<HTMLSpanElement>(null); const from = useRef<number | null>(null); const at = useRef(0); const dragged = useRef(false);
  const set = (part: number) => { at.current = part; const turn = Math.cos(part * Math.PI * 0.78); if (arm.current) arm.current.style.transform = `scaleY(${turn})`; if (ball.current) ball.current.style.transform = `translate3d(0,${(1 - turn) * 118}px,0) scale(${1 + Math.sin(part * Math.PI * 0.78) * 0.22})`; };
  const glide = (to: number, length: number, then?: () => void) => { const start = at.current; const begun = performance.now(); const step = (now: number) => { const part = Math.min(1, (now - begun) / length); set(start + (to - start) * (to ? part * part : 1 - (1 - part) ** 3)); if (part < 1) requestAnimationFrame(step); else then?.(); }; requestAnimationFrame(step); };
  const release = (pull: boolean) => { if (pull) onPull(); glide(0, 420); };
  const down = (event: PointerEvent) => { if (disabled) return; from.current = event.clientY; dragged.current = false; event.currentTarget.setPointerCapture(event.pointerId); play("lever"); };
  const move = (event: PointerEvent) => { if (from.current === null) return; const part = Math.max(0, Math.min(1, (event.clientY - from.current) / 170)); if (part > 0.04) dragged.current = true; if (dragged.current) set(part); };
  const up = () => { if (from.current === null) return; from.current = null; if (dragged.current) release(at.current > 0.55); };
  return <button className="rl-lever" aria-label="Pull the lever" tabIndex={-1} disabled={disabled} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={() => { if (!dragged.current) glide(1, 170, () => release(true)); dragged.current = false; }}><span className="rl-hinge" /><span className="rl-arm" ref={arm} /><span className="rl-ball" ref={ball} /></button>;
}

const Actions = memo(function Actions({ deck, link, ready }: { deck: SiteDeck | null; link: string; ready: boolean }) {
  return <div className={`rl-actions${ready ? "" : " is-waiting"}`} inert={!ready}>
    <a className="rl-use" href={link || undefined} target="_blank" rel="noreferrer"><Swords size={18} />Open in Clash Royale</a>
    {deck && <><SaveDeckButton deck={deck} /><ShareButton path={`/deck/${deck.key}`} image={`/og/deck/${deck.key}.png`} title={deck.name} /><button className="btn" onClick={() => void challenge(deck)}><Users size={16} />Spin for a friend</button></>}
  </div>;
});

const Recent = memo(function Recent({ list, busy, onShow }: { list: Past[]; busy: boolean; onShow: (key: string) => void }) {
  if (!list.length) return null;
  return <section className="stack"><h2 className="h2">Last spins</h2><div className="rl-recent">{list.map((entry) => { const cards = parseDeckKey(entry.key); return cards && <button className="panel" key={entry.key} disabled={busy} onClick={() => onShow(entry.key)}><strong className="truncate">{entry.name}</strong><DeckCards cards={cards} /></button>; })}</div></section>;
}, (before, after) => before.busy === after.busy && before.list.map((entry) => entry.key).join() === after.list.map((entry) => entry.key).join());

/** The payout: a hop along the cards, and coins to match how good the deck is. */
function celebrate(machine: HTMLElement | null, won: Payout) {
  if (!machine) return;
  machine.querySelectorAll<HTMLElement>(".rl-window").forEach((card, index) => card.animate([{ transform: "none" }, { transform: `translate3d(0,-${won === "small" ? 4 : 9}px,0)`, easing: "ease-in" }, { transform: "none" }], { duration: 260, delay: index * 45, easing: "ease-out" }));
  const count = won === "big" ? 34 : won === "good" ? 12 : 0; if (!count) return;
  const tray = document.createElement("div"); tray.className = "rl-coins"; const { offsetWidth: width, offsetHeight: height } = machine; let left = count;
  for (let index = 0; index < count; index += 1) {
    const coin = document.createElement("i"); const side = (Math.random() - 0.5) * width * (won === "big" ? 1 : 0.7); const up = height * (0.35 + Math.random() * 0.4); const turns = 360 * (2 + Math.floor(Math.random() * 3)); tray.append(coin);
    coin.animate([
      { transform: "translate3d(0,0,0) rotateY(0) scale(.5)", opacity: 1, easing: "cubic-bezier(.15,.7,.45,1)" },
      { transform: `translate3d(${side * 0.6}px,${-up}px,0) rotateY(${turns / 2}deg) scale(1)`, opacity: 1, offset: 0.42, easing: "cubic-bezier(.5,0,.85,.4)" },
      { transform: `translate3d(${side}px,${height * 0.3}px,0) rotateY(${turns}deg) scale(1)`, opacity: 1, offset: 0.94 },
      { transform: `translate3d(${side}px,${height * 0.36}px,0) rotateY(${turns}deg) scale(1)`, opacity: 0 },
    ], { duration: 1050 + Math.random() * 500, delay: Math.random() * (won === "big" ? 900 : 260), fill: "both" }).onfinish = () => { left -= 1; if (!left) tray.remove(); };
  }
  machine.append(tray);
}

/** Sends a link that spins on the friend's phone and stops on this deck. */
async function challenge(deck: SiteDeck) {
  const url = `${window.location.origin}/roulette?deck=${siteDeckKey(deck.cards)}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: "Your spin", url });
    else { await navigator.clipboard.writeText(url); toast("Link copied"); }
  } catch (error) { if ((error as Error).name !== "AbortError") toast("Could not share"); }
}
