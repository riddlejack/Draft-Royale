import { Ban, EyeOff, Hand, Lock, LogOut, WifiOff } from "lucide-react";
import { memo, type ReactNode } from "react";
import { deckSlots, isChampionCard, isFixedArenaElixirCost, type ArenaCard, type ArenaEntry, type ArenaParticipant } from "@draft-royale/shared";
import { ArenaCardFace, FormIcon } from "./ArenaCardFace";

const SPECIAL_SLOTS = [{ label: "Evo", form: "evolution" }, { label: "Hero", form: "hero" }, { label: "Wild", form: null }] as const;

/** Places a deck the way the game does: evolution, hero or champion, wild, then the other five. */
export const slotDeck = (deck: readonly ArenaEntry[], cards: ReadonlyMap<string, ArenaCard>) => deckSlots(deck, (entry) => isChampionCard(cards.get(entry.cardKey)));
export function averageElixir(deck: readonly ArenaEntry[], cards: ReadonlyMap<string, ArenaCard>) {
  const costs = deck.map((entry) => cards.get(entry.cardKey)?.elixir).filter((cost): cost is number => cost !== undefined && isFixedArenaElixirCost(cost));
  return costs.length ? (costs.reduce((sum, cost) => sum + cost, 0) / costs.length).toFixed(1) : null;
}

/** What is left of a player's three bans. */
export const BanPips = ({ left }: { left: number }) => <span className="ban-pips" aria-hidden="true">{[1, 2, 3].map((pip) => <i key={pip} className={pip <= left ? "" : "is-used"} />)}</span>;

export const DeckTray = memo(function DeckTray({ participant, name, cards, side, active, special, hidden: unseen = false, disconnected = false, takeable, lifted, onTake, children }: {
  participant: ArenaParticipant; name: string; cards: ReadonlyMap<string, ArenaCard>; side: "you" | "rival"; active: boolean; special: boolean; disconnected?: boolean; /** Blind drafts: this deck stays face down until the end. */ hidden?: boolean;
  /** Steal drafts: the cards here that may be taken now. */
  takeable?: ReadonlySet<string>; lifted?: string; onTake?: (cardKey: string) => void; children?: ReactNode;
}) {
  const slots = slotDeck(participant.deck, cards); const elixir = averageElixir(participant.deck, cards);
  // Cards the rival holds but we may not see yet lie face down.
  let hidden = Math.max(0, participant.deckCount - participant.deck.length);
  const faceDown = slots.map((slot) => !slot && hidden > 0 && Boolean(hidden--));
  return <section className={`tray is-${side} ${active ? "is-active" : ""}`} aria-label={`${name}, ${participant.deckCount} of 8 cards`}>
    <header><strong className="truncate">{name}</strong>{side === "rival" && participant.canSteal && <span className="tray-tag is-steal"><Hand size={13} />Can steal</span>}{side === "rival" && participant.bansLeft !== undefined && <span className="tray-tag is-ban" role="img" aria-label={`${participant.bansLeft} bans left`}><Ban size={13} /><BanPips left={participant.bansLeft} /></span>}{unseen && <span className="tray-tag"><EyeOff size={13} />Hidden</span>}{participant.left ? <span className="tray-off"><LogOut size={13} />Left</span> : disconnected && <span className="tray-off"><WifiOff size={13} />Disconnected</span>}<span className="tray-count">{participant.deckCount}/8{elixir && <><i className="elixir-dot" />{elixir}</>}</span>{children}</header>
    <div className="tray-slots">{slots.map((entry, index) => {
      const card = entry && cards.get(entry.cardKey); const label = special ? SPECIAL_SLOTS[index] : undefined;
      return <span className={`tray-slot ${card || faceDown[index] ? "is-filled" : label ? "is-special" : ""}`} key={index} data-tray-seat={participant.seat} data-tray-slot={index} data-tray-card={entry?.cardKey} title={card ? card.name : label?.label}>
        {card ? <>{onTake ? <button type="button" disabled={!takeable?.has(card.key)} className={`tray-take ${lifted === card.key ? "is-lifted" : ""}`} aria-pressed={lifted === card.key} aria-label={takeable?.has(card.key) ? `Steal ${card.name}` : card.name} onClick={() => onTake(card.key)}><ArenaCardFace card={card} form={entry.form} /></button> : <ArenaCardFace card={card} form={entry.form} />}{entry.stolen && <span className="stolen-mark" role="img" aria-label="Stolen"><Lock size={11} /></span>}</> : faceDown[index] ? <span className="card-back" /> : label && <span className="slot-label">{label.form && <FormIcon form={label.form} />}{label.label}</span>}
      </span>;
    })}</div>
  </section>;
});
