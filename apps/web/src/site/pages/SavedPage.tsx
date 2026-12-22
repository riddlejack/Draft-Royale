import { useMemo, useState } from "react";
import { Dices, Hammer, Pencil, Trash2 } from "lucide-react";
import type { DeckDefinition, PlayerPage, SiteDeck } from "@draft-royale/shared";
import { fitDeck, parseDeckKey, siteDeckKey, targetLevel } from "@draft-royale/shared";
import { definitionToSite, filled, siteToDefinition, toSiteDeck, toSlots } from "../../arena/decks/deckForms";
import { sharedDeckFromLocation, sharedPairFromLocation } from "../../arena/decks/deckUtils";
import { SaveDeckButton } from "../../arena/decks/SaveDeckButton";
import { removeDeck, renameDeck, saveDeck, useSavedDecks } from "../../arena/decks/savedDecks";
import { useApi } from "../api";
import { useCards } from "../cards";
import { useMe } from "../me";
import { Link, navigate, tagPath, useSearch } from "../router";
import { DeckCards, DeckTile, Empty, ownedMap, ShareButton, Sheet, Skeleton, toast } from "../ui";
import { dropFinishedBoard } from "./build-board";
import { decodeDuel, duelPath, storeDuels, useSavedDuels, type DuelSet } from "./duel-board";
import "./saved.css";

export default function SavedPage() {
  const cards = useCards(); const me = useMe(); const saved = useSavedDecks(); const search = useSearch();
  const player = useApi<PlayerPage>(me ? `/api/players/${tagPath(me.tag)}` : null);
  const owned = useMemo(() => ownedMap(player.data?.player.cards), [player.data]); const target = player.data ? targetLevel(player.data.player.cards) : undefined;
  const [naming, setNaming] = useState<DeckDefinition | null>(null); const [undo, setUndo] = useState<{ name: string; back: () => void } | null>(null);
  const byKey = useMemo(() => new Map([...cards.values()].map((card) => [card.key, card])), [cards]);
  const decks = useMemo(() => saved.flatMap((entry) => { const site = definitionToSite(entry, byKey, cards); return site ? [{ entry, site }] : []; }), [saved, byKey, cards]);
  // Links from the old site carry one deck, or two for a 2v2 pair, written out in full.
  const shared = useMemo(() => {
    const query = new URLSearchParams(search); const asked = query.has("deck") || query.has("pair");
    if (!asked || !cards.size) return null;
    const own = parseDeckKey(query.get("deck") ?? ""); const one = sharedDeckFromLocation(); const pair = sharedPairFromLocation() ?? (one ? [one] : []);
    return own ? [toSiteDeck(filled(toSlots(own, cards)), cards)] : pair.flatMap((entry) => definitionToSite(entry, byKey, cards) ?? []);
  }, [search, cards, byKey]);
  const level = (deck: SiteDeck) => owned && target ? fitDeck(deck, owned, { target }) : deck;
  const duels = useSavedDuels(); const dropDuel = (entry: DuelSet) => { const before = duels; storeDuels(duels.filter((known) => known.id !== entry.id)); setUndo({ name: entry.name, back: () => storeDuels(before) }); };
  const drop = (entry: DeckDefinition) => { const back = removeDeck(entry); setUndo({ name: entry.name, back }); };
  const keepShared = () => { for (const deck of shared ?? []) { const next = siteToDefinition(deck, cards); if (next) void saveDeck(next); } toast("Saved"); navigate("/saved", { replace: true }); };

  return <main className="page saved">
    {shared && (shared.length ? <section className="stack"><div className="row spread"><h1 className="h1">Shared {shared.length > 1 ? "decks" : "deck"}</h1>{shared.length > 1 && <button className="btn sm" onClick={keepShared}>Save both</button>}</div>
      <div className="sv-grid">{shared.map((deck) => <DeckTile key={deck.key} deck={level(deck)} owned={owned} target={target} extra={<div className="sv-tools"><SaveDeckButton deck={deck} small /><Link className="btn sm" to={`/build?deck=${deck.key}`}><Hammer size={15} />Edit</Link></div>} />)}</div></section>
      : <Empty title="That deck link is not valid"><Link className="btn gold" to="/decks">Decks</Link></Empty>)}
    {!shared && duels.length > 0 && cards.size > 0 && <section className="stack"><div className="row spread"><h1 className="h1">Duel sets</h1><Link className="btn sm" to="/build/duel"><Hammer size={15} />Duel builder</Link></div>
      <div className="sv-grid">{duels.map((entry) => { const sets = decodeDuel(entry.set)!; const path = duelPath(sets, entry.name); return <article className="panel stack" key={entry.id}><Link to={path} className="sv-duel" aria-label={entry.name}><strong>{entry.name}</strong>{sets.map((deck, index) => filled(deck).length > 0 && <DeckCards key={index} cards={filled(deck)} owned={owned} target={target} />)}</Link>
        <div className="sv-tools"><Link className="btn sm" to={path}><Hammer size={15} />Edit</Link><ShareButton small path={path} title={entry.name} /><button className="btn sm icon" aria-label={`Remove ${entry.name}`} onClick={() => dropDuel(entry)}><Trash2 size={15} /></button></div></article>; })}</div></section>}
    {(!shared || decks.length > 0) && <section className="stack"><div className="row spread">{shared ? <h2 className="h2">Saved</h2> : <h1 className="h1">{duels.length ? "Decks" : "Saved"}</h1>}{decks.length > 0 && <Link className="btn sm" to="/build" onClick={dropFinishedBoard}><Hammer size={15} />New deck</Link>}</div>
      {!cards.size ? <div className="sv-grid"><Skeleton height={190} count={2} /></div> : decks.length ? <div className="sv-grid">{decks.map(({ entry, site }) => <DeckTile key={entry.id} deck={level(site)} owned={owned} target={target} extra={<div className="sv-tools">
        <Link className="btn sm" to={`/build?deck=${siteDeckKey(site.cards)}`}><Hammer size={15} />Edit</Link><button className="btn sm" onClick={() => setNaming(entry)}><Pencil size={14} />Rename</button><ShareButton small path={`/deck/${site.key}`} image={`/og/deck/${site.key}.png`} title={site.name} /><button className="btn sm icon" aria-label={`Remove ${entry.name}`} onClick={() => drop(entry)}><Trash2 size={15} /></button>
      </div>} />)}</div>
        : <Empty title="No saved decks"><div className="row wrap" style={{ justifyContent: "center" }}><Link className="btn gold" to="/decks">Decks</Link><Link className="btn" to="/roulette"><Dices size={17} />Roulette</Link><Link className="btn" to="/build"><Hammer size={16} />Build</Link></div></Empty>}
    </section>}
    {undo && <div className="sv-undo" role="status"><span className="truncate">Removed {undo.name}</span><button onClick={() => { undo.back(); setUndo(null); }}>Undo</button></div>}
    {naming && <Rename deck={naming} onClose={() => setNaming(null)} />}
  </main>;
}
function Rename({ deck, onClose }: { deck: DeckDefinition; onClose: () => void }) {
  const [name, setName] = useState(deck.name);
  return <Sheet title="Rename" onClose={onClose}><form className="stack" onSubmit={(event) => { event.preventDefault(); void renameDeck(deck, name); onClose(); }}><input className="sv-name" autoFocus value={name} maxLength={80} aria-label="Deck name" onFocus={(event) => event.currentTarget.select()} onChange={(event) => setName(event.target.value)} /><button className="btn gold big" disabled={!name.trim()}>Save</button></form></Sheet>;
}
