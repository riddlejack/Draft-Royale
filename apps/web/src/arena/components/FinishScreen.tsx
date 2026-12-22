import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Bookmark, Check, RotateCcw, Swords, X } from "lucide-react";
import type { ArenaCard, ArenaView, DeckDefinition } from "@draft-royale/shared";
import { Link, tagPath } from "../../site/router";
import { ShareButton, toast } from "../../site/ui";
import { createDeckId, readSavedDecks, writeSavedDecks } from "../decks/deckUtils";
import { readSocialIdentity } from "../socialClient";
import { play } from "../../lib/sound";
import { ArenaCardFace } from "./ArenaCardFace";
import { averageElixir, slotDeck } from "./DeckTray";
import { rivalName, tagOf, type ArenaRoomState } from "./useArenaRoom";
import { battleTitle, modeTitle, twistOf } from "./rules";

/** When the first pair of blind cards turns over, and how long until the next. */
const FLIP_AT = 650; const FLIP_EVERY = 190;

function FinishedDeck({ room, seat, name, cards, common, flip = false }: { room: ArenaView; seat: string; name: string; cards: ReadonlyMap<string, ArenaCard>; common?: ReadonlySet<string>; flip?: boolean }) {
  const player = room.participants.find((item) => item.seat === seat)!;
  return <section className={`finish-deck ${seat === room.viewer ? "is-you" : "is-rival"}`}>
    <header><h2 className="h2 truncate">{name}</h2><span className="tray-count"><i className="elixir-dot" />{averageElixir(player.deck, cards) ?? "?"}</span></header>
    <div className="finish-cards">{slotDeck(player.deck, cards).map((entry, index) => { const card = entry && cards.get(entry.cardKey); if (!card) return <span key={index} />;
      const face = <ArenaCardFace card={card} form={entry.form} />;
      return <span key={index} title={card.name} className={common?.has(card.key) ? "is-common" : undefined} style={{ animationDelay: `${index * 45}ms`, "--flip": `${FLIP_AT + index * FLIP_EVERY}ms` } as CSSProperties}>{flip ? <span className="flip"><span className="flip-face">{face}</span><span className="flip-back" aria-hidden="true"><span className="card-back" /></span></span> : face}</span>; })}</div>
  </section>;
}

/** `fresh` is true for somebody who just drafted; a blind draft then turns both decks over together. */
export function FinishScreen({ room, cards, state, fresh = false, onNew, onLeave }: { room: ArenaView; cards: ReadonlyMap<string, ArenaCard>; state: ArenaRoomState; fresh?: boolean; onNew: () => void; onLeave: () => void }) {
  const you = room.participants.find((player) => player.seat === room.viewer)!; const rival = room.participants.find((player) => player.seat !== room.viewer)!;
  const name = rivalName(rival); const [saved, setSaved] = useState(false);
  const mirror = Boolean(room.settings.mirrorMode); const yourTag = tagOf(you); const theirTag = tagOf(rival);
  const twist = twistOf(room.settings); const blind = twist === "blind"; const sabotage = twist === "sabotage"; const flip = (blind || (sabotage && room.settings.mode !== "mega")) && fresh; const shared = blind && room.settings.mode === "mega";
  const gone = Boolean(rival.left) || (!rival.connected && !rival.bot); const resultId = room.resultId ?? room.id;
  const common = useMemo(() => { const theirs = new Set(rival.deck.map((entry) => entry.cardKey)); return new Set(you.deck.map((entry) => entry.cardKey).filter((key) => theirs.has(key))); }, [you.deck, rival.deck]);
  useEffect(() => {
    if (!flip) return;
    const timers = [...Array.from({ length: 8 }, (_, index) => setTimeout(() => play("lift", { rate: 1 + index * .06 }), FLIP_AT + index * FLIP_EVERY)), setTimeout(() => play("win"), FLIP_AT + 8 * FLIP_EVERY + 180)];
    return () => timers.forEach(clearTimeout);
  }, [flip]);
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let live = true; const url = `/og/draft/${resultId}.png`;
    void fetch(url, { method: "HEAD" }).then((response) => { if (live && response.ok && response.headers.get("content-type")?.startsWith("image/")) setImage(url); }).catch(() => undefined);
    return () => { live = false; };
  }, [resultId]);
  const save = () => {
    const entries = room.export?.entries ?? you.deck; const profile = readSocialIdentity()?.profileId;
    const deck: DeckDefinition = { id: createDeckId(), name: `${modeTitle(room.settings)} ${new Date().toLocaleDateString("en", { month: "short", day: "numeric" })}`, mode: "custom", cards: entries.map((entry) => entry.cardKey), forms: Object.fromEntries(entries.filter((entry) => entry.form !== "base").map((entry) => [entry.cardKey, entry.form])), source: { kind: "local", label: "Drafted" }, updatedAt: new Date().toISOString() };
    writeSavedDecks([deck, ...readSavedDecks(profile)], profile); setSaved(true); toast("Deck saved");
  };
  return <main className="full finish"><div className="full-in">
    <header className="full-bar"><button className="btn sm icon" onClick={onLeave} aria-label="Close"><X size={18} /></button><div className="full-title"><h1 className="h2">{modeTitle(room.settings)}</h1><span className="tag">{battleTitle(room.settings)}</span></div></header>
    <div className={`finish-decks ${mirror ? "is-mirror" : ""} ${blind || flip ? "is-blind" : ""} ${flip ? "is-revealing" : ""}`}><FinishedDeck room={room} seat={you.seat} name={mirror ? "Both decks" : sabotage ? "Your deck" : "You"} cards={cards} common={shared ? common : undefined} flip={flip} />{!mirror && <FinishedDeck room={room} seat={rival.seat} name={name} cards={cards} common={shared ? common : undefined} flip={flip && !sabotage} />}</div>
    {shared && <p className={`both-picked ${flip ? "is-late" : ""}`}>Both picked<b>{common.size}</b></p>}
    {room.exportError && <p className="loss small" role="alert">{room.exportError}</p>}
    {state.error && <p className="loss small" role="alert">{state.error}</p>}
    <div className="finish-actions">
      {room.export && <a className="btn gold big" href={room.export.url} target="_blank" rel="noreferrer"><Swords size={20} />Open in Clash Royale</a>}
      {gone && !rival.ready ? <div className="rematch-gone"><p role="status">{name} left{you.ready ? " · rematch asked" : ""}</p><button className="btn big" disabled={state.pending} onClick={onNew}><Swords size={18} />New invite</button></div>
        : <button className={`btn big ${rival.ready && !rival.bot ? "is-asked" : ""}`} disabled={state.pending || (you.ready && !rival.bot)} onClick={() => void state.run(() => state.command("rematch"))}><RotateCcw size={18} />{you.ready && !rival.bot ? `Waiting for ${name}` : rival.ready && !rival.bot ? `${name} wants a rematch` : "Rematch"}</button>}
      <div className="row finish-more"><button className="btn" disabled={saved} onClick={save}>{saved ? <Check size={16} /> : <Bookmark size={16} />}{saved ? "Saved" : "Save deck"}</button><ShareButton path={`/draft/${resultId}`} image={image} title="Draft Royale" />{yourTag && theirTag && yourTag !== theirTag && <Link className="btn" to={`/vs/${tagPath(yourTag)}/${tagPath(theirTag)}`}>Rivalry</Link>}</div>
    </div>
  </div></main>;
}
