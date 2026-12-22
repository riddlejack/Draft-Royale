import { useEffect, useMemo } from "react";
import { ArrowRight, Check, Pencil } from "lucide-react";
import type { DeckMatchup, DeckPage as DeckData, SiteCard, SiteDeck } from "@draft-royale/shared";
import { siteCardToken, siteDeckKey } from "@draft-royale/shared";
import { QrCode } from "../../arena/components/QrCode";
import { SaveDeckButton } from "../../arena/decks/SaveDeckButton";
import { knownDeck, useApi } from "../api";
import { DeckFixes } from "../DeckFixes";
import { cardArt, elixirOf, gameLink, useCards } from "../cards";
import { useMe } from "../me";
import { AddMe, useMine, type Mine } from "../mine";
import { Link, match, tagPath, usePath } from "../router";
import { CardArt, compact, CopyButton, DeckCards, DeckNumbers, Failure, FitSteps, FitTag, LevelStepper, OpenInGame, percent, ShareButton, Skeleton, Stat } from "../ui";
import "./deck.css";

function Fit({ deck, mine }: { deck: SiteDeck; mine: Mine }) {
  const fit = mine.fit(deck);
  return <section className="panel stack fit">
    <div className="row spread"><Link to={`/p/${tagPath(mine.player.tag)}`} className="h2 truncate">{mine.player.name}</Link><FitTag deck={fit} /></div>
    <div className="row spread"><LevelStepper value={mine.target} onChange={mine.setTarget} /><span className="fit-score"><b>{fit.fit}</b>/100</span></div>
    <div className="meter"><i style={{ width: `${fit.fit}%` }} /></div>
    <FitSteps deck={fit} limit={8} />
  </section>;
}

function Matchups({ title, tone, rows }: { title: string; tone: "win" | "loss"; rows: readonly DeckMatchup[] }) {
  const cards = useCards(); const byName = new Map([...cards.values()].map((card) => [card.name, card]));
  return <section className="stack"><h2 className="h2">{title}</h2><ul className={`match is-${tone}`}>{rows.map(({ archetype, games, winRate }) => { const card = byName.get(archetype); return <li key={archetype}>
    {card ? <span className="card"><img src={cardArt(card)} alt="" loading="lazy" /></span> : <span />}
    <span className="match-in"><span className="row spread"><strong className="truncate">{archetype}</strong><span className="numbers"><b className={winRate >= .5 ? "win" : "loss"}>{percent(winRate)}</b><span>{compact(games)} games</span></span></span><span className="track"><i style={{ width: percent(winRate) }} /></span></span>
  </li>; })}</ul></section>;
}

/** A variant is the same deck with a card or two swapped, so only the swap is worth showing. */
function Variant({ deck, from }: { deck: SiteDeck; from: SiteDeck }) {
  const has = (cards: readonly SiteCard[]) => new Set(cards.map(siteCardToken)); const mine = has(from.cards); const theirs = has(deck.cards);
  const out = from.cards.filter((card) => !theirs.has(siteCardToken(card))); const into = deck.cards.filter((card) => !mine.has(siteCardToken(card)));
  return <Link className="variant" to={`/deck/${deck.key}`}>
    <span className="swap"><span className="out">{out.map((card) => <CardArt key={card.id} card={card} />)}</span><ArrowRight size={18} /><span>{into.map((card) => <CardArt key={card.id} card={card} />)}</span></span>
    <DeckNumbers deck={deck} />
  </Link>;
}

export default function DeckPage() {
  const token = match("/deck/:token", usePath())?.token ?? "";
  const { data: loaded, error, retry } = useApi<DeckData>(`/api/site/deck/${encodeURIComponent(token)}`); const listed = useMemo(() => knownDeck(token), [token]);
  // Coming from a list, the deck itself is known already.
  const data = loaded ?? (listed && { deck: listed, byShelf: [], best: [], worst: [], variants: [] });
  const cards = useCards(); const me = useMe(); const { mine, loading, error: mineError, retry: mineRetry } = useMine();
  const name = data?.deck.name;
  useEffect(() => { if (name) document.title = `${name} · Draft Royale`; }, [name]);
  if (error) return <main className="page"><Failure error={error} retry={retry}><Link className="btn gold" to="/decks">Decks</Link></Failure></main>;
  if (!data) return <main className="page"><Skeleton height={420} /><Skeleton height={180} count={2} /></main>;
  const { deck, byShelf, best, worst, variants } = data;
  const costs = deck.cards.flatMap((card) => elixirOf(cards.get(card.id)) ?? []).sort((a, b) => a - b);
  const kind = deck.archetype === "Other" ? "" : deck.archetype;
  const path = `/deck/${siteDeckKey(deck.cards)}`; const link = gameLink(deck);
  return <main className="page deck-page">
    <section className="deck-hero">
      <div className="deck-main">
        <div className="deck-title"><h1 className="h1">{deck.name}</h1>{deck.labels.map((label) => <span className="tag" key={label}>{label === "Famous" && <Check size={12} />}{label}</span>)}</div>
        <DeckCards cards={deck.cards} owned={mine?.owned} target={mine?.target} four />
      </div>
      <aside className="deck-side">
        <div className="deck-stats">
          {deck.stat && <Stat value={percent(deck.stat.winRate, 1)} label={`wins, ${compact(deck.stat.games)} games`} tone={deck.stat.winRate >= .5 ? "win" : undefined} />}
          <Stat value={deck.elixir.toFixed(1)} label="elixir" />
          {costs.length === 8 && <Stat value={costs.slice(0, 4).reduce((sum, cost) => sum + cost, 0)} label="4-card cycle" />}
        </div>
        <OpenInGame deck={deck} />
        <div className="deck-acts"><SaveDeckButton deck={deck} /><ShareButton path={path} title={deck.name} /><CopyButton text={link} label="Link" /><Link className="btn" to={`/build?deck=${deck.key}`}><Pencil size={16} />Edit</Link></div>
        {me ? mine ? <Fit deck={deck} mine={mine} /> : loading ? <Skeleton height={150} /> : mineError && <Failure error={mineError} retry={mineRetry} /> : <AddMe />}
        <div className="deck-qr"><QrCode text={window.location.origin + path} /><strong>Open on your phone</strong></div>
      </aside>
    </section>
    <DeckFixes key={deck.key} cards={deck.cards} tag={me?.tag} owned={mine?.owned} target={mine?.target} rated={Boolean(deck.stat)} />
    {(best.length > 0 || worst.length > 0) && <div className="grid-2">{best.length > 0 && <Matchups title={kind ? `${kind} beats` : "Beats"} tone="win" rows={best} />}{worst.length > 0 && <Matchups title={kind ? `${kind} loses to` : "Loses to"} tone="loss" rows={worst} />}</div>}
    {byShelf.length > 1 && <section className="stack"><h2 className="h2">By mode</h2><div className="modes-list">{byShelf.map(({ key, label, stat }) => <Link key={key} to={`/decks/${key}`}><strong className="truncate">{label}</strong><span className="track"><i style={{ width: percent(stat.winRate) }} /></span><span className="numbers"><b className={stat.winRate >= .5 ? "win" : ""}>{percent(stat.winRate)}</b><span>{compact(stat.games)} games</span></span></Link>)}</div></section>}
    {variants.length > 0 && <section className="stack"><h2 className="h2">Variants</h2><div className="variants">{variants.map((variant) => <Variant key={variant.key} deck={variant} from={deck} />)}</div></section>}
  </main>;
}
