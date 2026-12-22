import { useEffect, useMemo } from "react";
import { Swords } from "lucide-react";
import type { ArenaCard, ArenaResult } from "@draft-royale/shared";
import { ArenaApp } from "../../arena/ArenaApp";
import { ArenaCardFace } from "../../arena/components/ArenaCardFace";
import { averageElixir } from "../../arena/components/DeckTray";
import { battleTitle, modeTitle } from "../../arena/components/rules";
import { clashDeckLink } from "../../arena/decks/deckUtils";
import "../../arena/arena.css";
import { useApi } from "../api";
import { useCards } from "../cards";
import { Link, navigate } from "../router";

function ResultDeck({ player, name, side, byKey }: { player: ArenaResult["players"][number]; name: string; side: string; byKey: ReadonlyMap<string, ArenaCard> }) {
  const deck = { cards: player.cards.map((card) => card.cardKey), forms: Object.fromEntries(player.cards.filter((card) => card.form !== "base").map((card) => [card.cardKey, card.form])) };
  const link = clashDeckLink(deck, byKey);
  return <section className={`finish-deck ${side}`}>
    <header><h2 className="h2 truncate">{name}</h2><span className="tray-count"><i className="elixir-dot" />{averageElixir(player.cards.map((card) => ({ ...card, pickedBy: "a" })), byKey) ?? "?"}</span></header>
    <div className="finish-cards">{player.cards.map((entry) => { const card = byKey.get(entry.cardKey); return <span key={entry.cardKey} title={card?.name}>{card && <ArenaCardFace card={card} form={entry.form} />}</span>; })}</div>
    {link && <a className="btn gold" href={link} target="_blank" rel="noreferrer"><Swords size={17} />Open in Clash Royale</a>}
  </section>;
}

function Result({ id }: { id: string }) {
  const { data, error, retry } = useApi<ArenaResult>(`/api/arena/results/${id}`); const catalog = useCards();
  const byKey = useMemo(() => new Map([...catalog.values()].map((card) => [card.key, card])), [catalog]);
  if (error) return <main className="page"><div className="join-in result-gone"><h1 className="h1">{error.status === 404 ? "This result is gone" : "Result did not load"}</h1>{error.status !== 404 && <button className="btn big" onClick={retry}>Try again</button>}<Link className="btn gold big" to="/draft">Draft a friend</Link></div></main>;
  if (!data || !byKey.size) return <main className="page"><div className="skel" /></main>;
  const [one, two] = data.players; const named = (name: string | undefined, spare: string) => !name || name === "Player" ? spare : name;
  return <main className="page result-page"><header className="row wrap"><h1 className="h1">{modeTitle(data.settings)}</h1><span className="tag">{battleTitle(data.settings)}</span></header>
    <div className={`finish-decks ${data.settings.mirrorMode ? "is-mirror" : ""}`}>{one && <ResultDeck player={one} name={data.settings.mirrorMode ? "Both decks" : named(one.name, "Player 1")} side="is-you" byKey={byKey} />}{two && !data.settings.mirrorMode && <ResultDeck player={two} name={named(two.name, "Player 2")} side="is-rival" byKey={byKey} />}</div>
    <Link className="btn big" to="/draft" style={{ justifySelf: "center" }}>Draft a friend</Link></main>;
}

/** /draft/CODE is an invite with a preview in chats; /draft/RESULT-ID shows a finished draft. */
export default function DraftPage({ code }: { code?: string }) {
  const result = code && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(-\d{1,6})?$/i.test(code);
  useEffect(() => { if (code && !result) navigate(`/draft#join=${encodeURIComponent(code)}`, { replace: true }); }, [code, result]);
  if (!code) return <ArenaApp />;
  return result ? <Result id={code} /> : null;
}
