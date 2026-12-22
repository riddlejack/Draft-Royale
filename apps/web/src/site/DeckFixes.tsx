import { useRef, type ReactNode } from "react";
import { ArrowRight, Bird, CircleCheck, Droplet, Flame, SearchX, Target, Zap } from "lucide-react";
import type { CardSwap, DeckCheck, DeckFault, DeckFix, DeckFixes as Fixes, DeckRecord, OwnedCard, SiteCard, SiteDeck, Tally } from "@draft-royale/shared";
import { siteDeckKey } from "@draft-royale/shared";
import { archetypeOf, averageElixir } from "../arena/decks/deckForms";
import { useApi } from "./api";
import { cardName, useCards } from "./cards";
import { Link, tagPath } from "./router";
import { CardArt, compact, DeckCards, Failure, OpenInGame, percent, Skeleton } from "./ui";
import "./deck-fixes.css";

type Owned = ReadonlyMap<number, OwnedCard>;
const FAULTS: Record<Exclude<DeckFault, "evolution" | "hero">, { icon: typeof Bird; label: string }> = {
  win: { icon: Target, label: "No win condition" }, air: { icon: Bird, label: "No air defence" }, "small-spell": { icon: Zap, label: "No small spell" }, "big-spell": { icon: Flame, label: "No big spell or building" }, elixir: { icon: Droplet, label: "High elixir" },
};
const VERDICTS: Record<Fixes["verdict"], string> = { winning: "Winning", even: "Even", losing: "Losing", rare: "Few games" };
const games = (count: number) => `${compact(count)} game${count === 1 ? "" : "s"}`;

function Check({ check, elixir }: { check: DeckCheck; elixir: number }) {
  const cards = useCards(); const { fault, card } = check;
  if (fault === "evolution" || fault === "hero") {
    return <span className={`fx-chip is-${fault}`}>{card && <CardArt card={card} />}{card ? `${cardName(cards.get(card.id), card.form)} unused` : `${fault === "hero" ? "Hero" : "Evo"} slot empty`}</span>;
  }
  const { icon: Icon, label } = FAULTS[fault];
  return <span className="fx-chip"><Icon size={16} />{label}{fault === "elixir" && ` ${elixir.toFixed(1)}`}</span>;
}

/** The deck's own rate, or that of its kind when it is too rare, always saying which. */
function Rate({ record, verdict, own, kind, played }: { record: DeckRecord | null; verdict: Fixes["verdict"]; own: number; kind: string; played?: Tally }) {
  const mine = record && record.of !== "archetype";
  // Colour is a claim, so a deck's own rate only gets one when the games back it.
  const tone = !record ? "" : mine ? verdict === "winning" ? "win" : verdict === "losing" ? "loss" : "" : record.winRate >= .515 ? "win" : record.winRate < .485 ? "loss" : "";
  return <div className="fx-rate">
    {record && <><b className={tone}>{percent(record.winRate)}</b><span><strong>{mine ? record.of === "cards" ? "Wins, in any forms" : "Wins" : kind}</strong><span>{games(record.games)} · {record.shelf.label}</span></span></>}
    {played && played.games >= 3 ? <span className="fx-own"><strong>{played.wins}–{played.losses}</strong><span>With this deck</span></span> : !mine && <span className="fx-own"><strong>This deck</strong><span>{games(own)}</span></span>}
  </div>;
}

function Pair({ swap: { from, to }, named, owned, target }: { swap: CardSwap; named: boolean; owned?: Owned; target?: number }) {
  const cards = useCards(); const name = (card: SiteCard) => cardName(cards.get(card.id), card.form);
  return <span className="fx-pair" role="img" aria-label={`${name(from)} out, ${name(to)} in`}><span className="out"><CardArt card={from} /></span><ArrowRight size={16} /><CardArt card={to} owned={owned} target={target} />{named && <span className="fx-words"><span>{name(from)}</span><strong>{name(to)}</strong></span>}</span>;
}

function Use({ deck, label, onUse }: { deck: SiteDeck; label: string; onUse?: (deck: SiteDeck) => void }) {
  return onUse ? <button className="btn gold sm" onClick={() => onUse(deck)}>{label}</button> : <OpenInGame deck={deck} small />;
}

function Fix({ fix, losing, owned, target, onUse }: { fix: DeckFix; losing: boolean; owned?: Owned; target?: number; onUse?: (deck: SiteDeck) => void }) {
  const { deck, stat, before, shelf, swaps, forms } = fix; const changes = [...swaps, ...forms];
  return <li className="fx-fix">
    <div className="fx-pairs">{changes.map((swap) => <Pair key={swap.to.id} swap={swap} named={changes.length <= 2} owned={owned} target={target} />)}</div>
    <div className="fx-result">
      <span className="fx-gain">{before && <><span className={losing ? "loss" : "dim"}>{percent(before.winRate)}</span><ArrowRight size={16} /></>}<b>{percent(stat.winRate)}</b></span>
      <span className="small dim">{games(stat.games)} · {shelf.label}</span>
      <Link to={`/deck/${deck.key}`} className="small truncate fx-name">{deck.name}</Link>
    </div>
    <Use deck={deck} label={swaps.length ? "Swap" : "Change"} onUse={onUse} />
  </li>;
}

/**
 * How a deck does, what it lacks and which swaps have a better record. Give `tag` to keep to cards that player has.
 * `rated` leaves the deck's own win rate out where the page already shows it, and `onUse` puts a swap to use on the page itself.
 */
export function DeckFixes({ cards, title = "Deck check", tag, owned, target, showDeck = false, rated = false, played, onUse }: { cards: readonly SiteCard[]; title?: ReactNode; tag?: string; owned?: Owned; target?: number; showDeck?: boolean; rated?: boolean; /** This player's own record with the deck. */ played?: Tally; onUse?: (deck: SiteDeck) => void }) {
  const catalog = useCards(); const key = siteDeckKey(cards);
  const { data, error, retry } = useApi<Fixes>(`/api/site/deck/${key}/fixes${tag ? `?tag=${tagPath(tag)}` : ""}`);
  const last = useRef(data); if (data) last.current = data;
  const shown = data ?? (error ? null : last.current);
  if (error) return <Failure error={error} retry={retry} />;
  if (!shown) return <Skeleton height={showDeck ? 260 : 170} />;
  const { verdict, record, checks, fixes, closest, compared } = shown; const have = new Set(cards.map((card) => card.id));
  const faults = checks.filter(({ fault }) => fault in FAULTS).length;
  const at = shown.verdict === "winning" || shown.verdict === "even";
  const kind = !record || record.of !== "archetype" ? "" : checks.some(({ fault }) => fault === "win") ? "Decks with no win condition" : `All ${archetypeOf(cards, catalog)} decks`;
  return <section className="panel fx" aria-busy={!data}><div className={`fx-in${showDeck ? " has-deck" : ""}`}>
    <div className="fx-me">
      <div className="row spread"><h2 className="h2 truncate">{title}</h2>{verdict === "rare" && faults > 0 ? <span className="tag fx-tag is-losing">{faults} fault{faults > 1 && "s"}</span> : <span className={`tag fx-tag is-${verdict}`}>{VERDICTS[verdict]}</span>}</div>
      {showDeck && <Link to={`/deck/${key}`} aria-label="Open deck"><DeckCards cards={cards} owned={owned} target={target} /></Link>}
      {!(rated && record?.of === "deck") && <Rate record={record} verdict={verdict} own={shown.games} kind={kind} played={played} />}
      {checks.length > 0 && <div className="fx-checks">{checks.map((check) => <Check key={check.fault} check={check} elixir={averageElixir(cards, catalog)} />)}</div>}
    </div>
    <div className="fx-out">
      {fixes.length > 0 ? <ul className="fx-list">{fixes.map((fix) => <Fix key={fix.deck.key} fix={fix} losing={verdict === "losing"} owned={owned} target={target} onUse={onUse} />)}</ul>
        : (at || compared > 0 || !closest.length) && <p className={`fx-none${at ? " good" : ""}`}>{at || compared ? <CircleCheck size={22} /> : <SearchX size={22} />}<span><strong>{at || compared ? "No better swap found" : "No similar deck on record"}</strong>{compared > 0 && <span className="small dim">{compared} similar deck{compared === 1 ? "" : "s"} compared</span>}</span>{!at && !closest.length && <Link className="btn sm" to={tag ? "/decks/for-you" : "/decks"}>Decks</Link>}</p>}
      {closest.length > 0 && <div className="fx-closest"><h3>Closest winning deck{closest.length > 1 && "s"}</h3>{closest.map(({ deck, stat, shelf, shared }) => <article key={deck.key}>
        <div className="row spread"><Link to={`/deck/${deck.key}`} className="truncate fx-name">{deck.name}</Link><span className="tag">{shared} / 8 cards</span></div>
        <div className="deck">{deck.cards.map((card) => <span key={card.id} className={have.has(card.id) ? "" : "fx-new"}><CardArt card={card} owned={owned} target={target} /></span>)}</div>
        <div className="row spread"><span className="numbers"><b className="win">{percent(stat.winRate)}</b><span>{games(stat.games)} · {shelf.label}</span></span><Use deck={deck} label="Use" onUse={onUse} /></div>
      </article>)}</div>}
    </div>
  </div></section>;
}
