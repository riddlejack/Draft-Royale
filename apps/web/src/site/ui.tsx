import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Copy, Lock, Minus, Plus, Search, Share2, Swords } from "lucide-react";
import type { BattleResult, FitDeck, OwnedCard, SearchHit, SiteCard, SiteDeck, Tally } from "@draft-royale/shared";
import { cardArt, cardName, gameLink, useCards } from "./cards";
import { getJson, type SiteApiError } from "./api";
import { nowMs } from "./boot";
import { choosePlayer, isTagOnly, plainText } from "./find-player";
import { noteSeen } from "./me";
import { Link, navigate, tagPath } from "./router";

export const percent = (value: number, digits = 0) => `${(value * 100).toFixed(digits)}%`;
export const winRate = (tally: Tally) => tally.wins + tally.losses ? tally.wins / (tally.wins + tally.losses) : 0;
export const compact = (value: number) => new Intl.NumberFormat("en", { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
export function ago(value: string | null) {
  if (!value) return "";
  const minutes = Math.max(0, (nowMs() - Date.parse(value)) / 60_000);
  return minutes < 1 ? "now" : minutes < 60 ? `${Math.floor(minutes)}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : minutes < 43_200 ? `${Math.floor(minutes / 1440)}d ago` : new Date(value).toLocaleDateString("en", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

/** One card. With `owned` it shows the player's level, a missing card or a locked form. */
export function CardArt({ card, owned, target, style }: { card: SiteCard; owned?: ReadonlyMap<number, OwnedCard>; target?: number; style?: CSSProperties }) {
  const info = useCards().get(card.id);
  const mine = owned?.get(card.id);
  const missing = Boolean(owned) && !mine;
  const locked = mine && ((card.form === "evolution" && !mine.evolution) || (card.form === "hero" && !mine.hero));
  const name = cardName(info, card.form);
  return <span className={`card${missing ? " missing" : ""}`} style={style} title={name}>
    {info ? <img src={cardArt(info, card.form)} alt={name} loading="lazy" draggable={false} /> : <span className="blank" />}
    {owned && <span className={`lv${mine && target && mine.level < target ? " low" : ""}`}>{mine ? mine.level : "None"}</span>}
    {locked && <span className={`lock${card.form === "hero" ? " hero" : ""}`} title={`${name} not unlocked`}><Lock /></span>}
  </span>;
}
export function DeckCards({ cards, owned, target, wrap = false, four = false }: { cards: readonly SiteCard[]; owned?: ReadonlyMap<number, OwnedCard>; target?: number; wrap?: boolean; four?: boolean }) {
  return <div className={`deck${wrap ? " wrap" : ""}${four ? " four" : ""}`}>{cards.map((card) => <CardArt key={card.id} card={card} owned={owned} target={target} />)}</div>;
}
export const isFit = (deck: SiteDeck): deck is FitDeck => "fit" in deck;
const statusLabel = { ready: "Ready to play", close: "Almost there", far: "Needs work" } as const;
export function FitTag({ deck }: { deck: FitDeck }) { return <span className={`tag ${deck.status}`}>{statusLabel[deck.status]}</span>; }

export function Elixir({ value }: { value: number }) { return <span className="elx" title="Average elixir"><img src="/assets/placeholder-card.svg" alt="Elixir" />{value.toFixed(1)}</span>; }
/** Elixir, win rate and its sample size, in the order every deck shows them. */
export function DeckNumbers({ deck }: { deck: SiteDeck }) {
  return <span className="numbers"><Elixir value={deck.elixir} />{deck.stat && <><span><b className={deck.stat.winRate >= .5 ? "win" : ""}>{percent(deck.stat.winRate)}</b> wins</span><span>{compact(deck.stat.games)} games</span></>}</span>;
}
/** What stands between this account and the deck: cards to get, forms to unlock, levels to gain. */
export function FitSteps({ deck, limit = 5 }: { deck: FitDeck; limit?: number }) {
  const big = deck.upgrades.filter(({ from, to }) => to - from > 1);
  const raises = new Map((big.length || deck.missing.length || deck.lockedForms.length ? big : deck.upgrades).map((upgrade) => [upgrade.card.id, upgrade]));
  const locked = new Set(deck.lockedForms.map(({ id }) => id));
  const steps = [
    ...deck.missing.map((card) => ({ card, what: <b className="get">Not owned</b> })),
    ...deck.cards.filter(({ id }) => locked.has(id) || raises.has(id)).sort((a, b) => Number(locked.has(b.id)) - Number(locked.has(a.id))).map((card) => {
      const raise = raises.get(card.id);
      return { card, what: <>{locked.has(card.id) && <b className={`unlock ${card.form}`}><Lock size={12} />{card.form === "hero" ? "Hero" : "Evo"}</b>}{raise && <span>{raise.from} <em>→</em> {raise.to}</span>}</> };
    }),
  ];
  if (!steps.length) return null;
  return <div className="steps">{steps.slice(0, limit).map(({ card, what }, index) => <span key={`${card.id}-${index}`}><CardArt card={card} />{what}</span>)}{steps.length > limit && <span style={{ paddingLeft: 10 }}>+{steps.length - limit} more</span>}</div>;
}
export function LevelStepper({ value, onChange }: { value: number; onChange: (level: number) => void }) {
  return <span className="row target"><span className="eyebrow">Target</span><div className="step" role="group" aria-label="Target level"><button aria-label="Lower" disabled={value <= 1} onClick={() => onChange(value - 1)}><Minus size={18} /></button><b aria-live="polite">Level {value}</b><button aria-label="Higher" disabled={value >= 16} onClick={() => onChange(value + 1)}><Plus size={18} /></button></div></span>;
}

/** The standard deck panel, used on every page that lists decks. */
export function DeckTile({ deck, owned, target, extra }: { deck: SiteDeck | FitDeck; owned?: ReadonlyMap<number, OwnedCard>; target?: number; extra?: ReactNode }) {
  return <article className="panel deck-tile">
    <div className="row spread">
      <Link to={`/deck/${deck.key}`} className="name">{deck.name}</Link>
      <span className="row" style={{ gap: 6 }}>{isFit(deck) && <FitTag deck={deck} />}{!isFit(deck) && deck.labels.slice(0, 1).map((label) => <span className="tag" key={label}>{label}</span>)}</span>
    </div>
    <Link to={`/deck/${deck.key}`} aria-label={deck.name}><DeckCards cards={deck.cards} owned={owned} target={target} wrap /></Link>
    <div className="row spread">
      <DeckNumbers deck={deck} />
      <OpenInGame deck={deck} small />
    </div>
    {extra}
  </article>;
}
export function OpenInGame({ deck, small = false }: { deck: Pick<SiteDeck, "cards">; small?: boolean }) {
  const link = gameLink(deck);
  return link ? <a className={`btn gold${small ? " sm" : ""}`} href={link} target="_blank" rel="noreferrer"><Swords size={small ? 15 : 18} />{small ? "Use" : "Open in Clash Royale"}</a> : null;
}

export function ResultDots({ results }: { results: readonly BattleResult[] }) { return <span className="form" role="img" aria-label={results.join(", ")}>{results.map((result, index) => <i key={index} className={result} />)}</span>; }
export function WinBar({ tally }: { tally: Tally }) { return <div className="bar" role="img" aria-label={`${tally.wins} wins, ${tally.losses} losses`}><i style={{ width: percent(winRate(tally)) }} /></div>; }
export function Stat({ value, label, tone }: { value: ReactNode; label: string; tone?: "win" | "loss" }) { return <div className="stat"><b className={tone}>{value}</b><span>{label}</span></div>; }
export function Skeleton({ height = 120, count = 1 }: { height?: number; count?: number }) { return <>{Array.from({ length: count }, (_, index) => <div className="skel" key={index} style={{ minHeight: height }} aria-hidden="true" />)}</>; }
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="panel empty"><h2 className="h2" style={{ color: "var(--text)" }}>{title}</h2>{children}</div>; }
export function Failure({ error, retry, children }: { error: SiteApiError; retry: () => void; children?: ReactNode }) { return <Empty title={error.message}>{error.status !== 404 && <button className="btn" onClick={retry}>Try again</button>}{children}</Empty>; }

/** Finds a player by tag or by name. Tags go straight through; names search players already on record. */
export function PlayerSearch({ onPick, action = "Go", placeholder = "#TAG or name", autoFocus = false, quiet = false }: { /** May return a promise: the box stays busy until it settles and shows why it failed. */ onPick: (player: { tag: string; name?: string }) => void | Promise<unknown>; action?: string; placeholder?: string; autoFocus?: boolean; /** A plain button, for screens whose main action is elsewhere. */ quiet?: boolean }) {
  const [value, setValue] = useState(""); const [found, setFound] = useState<{ query: string; players: SearchHit[] } | null>(null); const [open, setOpen] = useState(false); const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState(""); const [busy, setBusy] = useState(false); const list = useId(); const box = useRef<HTMLFormElement>(null); const input = useRef<HTMLInputElement>(null); const typed = useRef("");
  const query = plainText(value); const hits = found?.query === query ? found.players.slice(0, 8) : [];
  const search = (text: string) => getJson<{ players: SearchHit[] }>(`/api/players/search?q=${encodeURIComponent(text)}`).then(({ players }) => players);
  useEffect(() => {
    if (query.length < 2 || isTagOnly(query)) return;
    let live = true;
    const timer = setTimeout(() => void search(query).then((players) => live && setFound({ query, players }), () => undefined), 220);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const run = async (work: () => void | Promise<unknown>) => {
    setProblem(""); setBusy(true);
    try { await work(); } catch (error) { setProblem((error as Error).message); } finally { setBusy(false); }
  };
  const pick = (player: SearchHit) => { noteSeen(player); setOpen(false); void run(() => onPick(player)); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !query) return;
    void run(async () => {
      // Go can come before the list does, so it waits for the answer to exactly this text.
      const players = query.length < 2 || isTagOnly(query) ? [] : await search(query);
      if (typed.current !== value) return;
      const choice = choosePlayer(value, players);
      if ("pick" in choice) { setOpen(false); await onPick(choice.pick); } else if ("problem" in choice) setProblem(choice.problem); else { setFound({ query, players }); setAsking(true); setOpen(true); }
    });
  };
  const move = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    const rows = [...box.current?.querySelectorAll<HTMLElement>(".hits button") ?? []];
    if (event.key === "Escape" && open && rows.length) { event.stopPropagation(); input.current?.focus(); setOpen(false); return; }
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !rows.length) return;
    event.preventDefault(); const at = rows.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1);
    if (at < 0) input.current?.focus(); else rows[Math.min(at, rows.length - 1)]!.focus();
  };
  return <div className="stack" style={{ gap: 8 }}>
    <form className="tagbox" onSubmit={submit} role="search" ref={box} onKeyDown={move}>
      <label className="field"><Search size={19} className="faint" style={{ marginRight: 10, flex: "none" }} /><input ref={input} value={value} onChange={(event) => { typed.current = event.target.value; setValue(event.target.value); setProblem(""); setAsking(false); setOpen(true); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} placeholder={placeholder} aria-label={placeholder} aria-controls={list} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="go" autoFocus={autoFocus} /></label>
      <button className={`btn big${quiet ? "" : " gold"}`} type="submit" aria-busy={busy}>{busy ? <span className="spin" role="status" aria-label="Loading" /> : action}</button>
      {open && hits.length > 0 && !busy && <div className="hits" id={list}>{asking && <p className="hits-ask" role="status">Which player?</p>}{hits.map((hit) => <button type="button" key={hit.tag} onClick={() => pick(hit)}><span className="hit-who"><span className="truncate">{hit.name}</span>{hit.clan && <span className="dim small truncate">{hit.clan}</span>}</span><span className="hit-tag dim small"><span>{hit.tag}</span>{hit.trophies ? <span>{compact(hit.trophies)} trophies</span> : null}</span></button>)}</div>}
    </form>
    {problem && <p className="small loss" role="alert">{problem}</p>}
  </div>;
}
export const openPlayer = (player: { tag: string }) => navigate(`/p/${tagPath(player.tag)}`);

let showToast: (message: string) => void = () => undefined;
export const toast = (message: string) => showToast(message);
export function Toaster() {
  const [message, setMessage] = useState("");
  useEffect(() => { let timer: ReturnType<typeof setTimeout>; showToast = (next) => { setMessage(next); clearTimeout(timer); timer = setTimeout(() => setMessage(""), 2600); }; return () => clearTimeout(timer); }, []);
  return message ? <div className="toast" role="status">{message}</div> : null;
}
/** How long a tap waits for the picture. Phones only open the share sheet shortly after a tap. */
const PICTURE_WAIT_MS = 1_500;
/** Shares the page with its picture where the device can, and copies the link where it cannot. */
export function ShareButton({ path, image, title, small = false }: { path: string; image?: string; title: string; small?: boolean }) {
  const [busy, setBusy] = useState(false); const picture = useRef<{ image: string; blob: Promise<Blob | null> } | null>(null);
  const phone = () => Boolean(navigator.share) && matchMedia("(pointer: coarse)").matches;
  /** Starts on touch, and keeps going after a tap that could not wait, so the next one has it. */
  const load = () => {
    if (!image || !phone()) return null;
    if (picture.current?.image !== image) {
      const blob = fetch(image).then((response) => response.ok && response.headers.get("content-type")?.startsWith("image/") ? response.blob() : null).catch(() => null);
      picture.current = { image, blob }; void blob.then((loaded) => { if (!loaded && picture.current?.blob === blob) picture.current = null; });
    }
    return picture.current.blob;
  };
  const share = async () => {
    setBusy(true);
    const url = new URL(path, window.location.origin).toString();
    try {
      if (phone()) {
        const blob = await Promise.race([load(), new Promise<null>((done) => { setTimeout(() => done(null), PICTURE_WAIT_MS); })]);
        const files = blob ? [new File([blob], `draft-royale.${blob.type === "image/png" ? "png" : "jpg"}`, { type: blob.type })] : [];
        await navigator.share(files.length && navigator.canShare?.({ files }) ? { files, title, url } : { title, url });
      } else { await navigator.clipboard.writeText(url); toast("Link copied"); }
    } catch (error) { if ((error as Error).name !== "AbortError") toast("Could not share"); } finally { setBusy(false); }
  };
  return <button className={`btn${small ? " sm" : ""}`} onPointerDown={() => void load()} onClick={() => void share()} disabled={busy}><Share2 size={16} />Share</button>;
}
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) { return <button className="btn sm" onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied"), () => toast("Could not copy"))}><Copy size={15} />{label}</button>; }

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null); const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null; const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    box.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", onKey); before?.focus(); };
  }, []);
  return <div className="sheet-back" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className="sheet stack" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}><h2 className="h2">{title}</h2>{children}</div></div>;
}
/** A player known only from battles comes without cards, which is not the same as owning none. */
export const ownedMap = (cards: readonly OwnedCard[] | undefined) => cards?.length ? new Map(cards.map((card) => [card.id, card])) : undefined;
