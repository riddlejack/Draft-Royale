import { useState } from "react";
import { Plus, X } from "lucide-react";
import type { ArenaCard, OwnedCard, SiteCard } from "@draft-royale/shared";
import { parseDeckKey } from "@draft-royale/shared";
import { formsIn, isChampion, SLOT_LABELS, type Slots } from "../../arena/decks/deckForms";
import { parseDeckImport } from "../../arena/decks/deckUtils";
import { cardName, useCards } from "../cards";
import { Link } from "../router";
import { CardArt, Sheet } from "../ui";

/** What is being built: one deck, or the four of a duel. */
export function BuildSwitch({ duel }: { duel: boolean }) {
  return <nav className="bd-switch" aria-label="Build"><Link to="/build" aria-current={duel ? undefined : "page"}>One deck</Link><Link to="/build/duel" aria-current={duel ? "page" : undefined}>Duel set</Link></nav>;
}
/** Narrows the cards to what an empty slot can hold. */
export const slotFilter = (slot: number | null, clear: () => void) => slot === null ? null : {
  label: `${SLOT_LABELS[slot] ?? "Empty"} slot`, clear, form: slot === 0 ? "evolution" as const : slot === 1 ? "hero" as const : undefined,
  test: slot === 0 ? evo : slot === 1 ? hero : slot === 2 ? all : plain,
};
const evo = (card: ArenaCard) => card.forms.some((form) => form.key === "evolution") && !isChampion(card); const hero = (card: ArenaCard) => isChampion(card) || card.forms.some((form) => form.key === "hero"); const all = () => true; const plain = (card: ArenaCard) => !isChampion(card);

/** One place in a deck. `drag` is what it hands over when it is dragged; a drop reports what came in. */
export function Slot({ drag, index, card, aimed, owned, target, onPress, onTurn, onDrop }: { drag: string; index: number; card: SiteCard | null; aimed: boolean; owned?: ReadonlyMap<number, OwnedCard>; target?: number; onPress: (index: number) => void; onTurn?: (index: number) => void; onDrop: (from: string, to: number) => void }) {
  const info = useCards().get(card?.id ?? 0); const [over, setOver] = useState(false); const label = SLOT_LABELS[index];
  return <div className={`bd-slot${index < 3 ? ` is-${index}` : ""}${aimed ? " is-aimed" : ""}${over ? " is-over" : ""}`}
    onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(event) => { event.preventDefault(); setOver(false); const from = event.dataTransfer.getData("text/plain"); if (from !== drag && /^\d(\.\d)?$/.test(from)) onDrop(from, index); }}>
    <button className="bd-slot-card" draggable={Boolean(card)} onDragStart={(event) => { event.dataTransfer.setData("text/plain", drag); event.dataTransfer.effectAllowed = "move"; }} onClick={() => onPress(index)} aria-pressed={card ? undefined : aimed} aria-label={card ? `Remove ${cardName(info, card.form)}` : `Add ${label ? `${label} ` : ""}card`}>
      {card ? <CardArt key={`${card.id}${card.form}`} card={card} owned={owned} target={target} /> : <Plus size={20} />}{card && <span className="bd-remove" aria-hidden="true"><X size={13} /></span>}
    </button>
    {label && <span className="bd-kind">{label}</span>}
    {onTurn && <button className="bd-turn" onClick={() => onTurn(index)} aria-label="Change form">{card?.form === "evolution" ? "Evo" : card?.form === "hero" ? "Hero" : "Base"}</button>}
  </div>;
}


/** A full deck has no room for one more, so this asks which card makes way. */
export function SwapSheet({ id, deck, owned, target, onClose, onSwap }: { id: number; deck: Slots; owned?: ReadonlyMap<number, OwnedCard>; target?: number; onClose: () => void; onSwap: (slot: number) => void }) {
  return <Sheet title={`Replace with ${cardName(useCards().get(id))}`} onClose={onClose}><div className="bd-swap">{deck.map((card, slot) => card && <button type="button" key={card.id} onClick={() => onSwap(slot)}><CardArt card={card} owned={owned} target={target} /></button>)}</div><button type="button" className="btn" onClick={onClose}>Cancel</button></Sheet>;
}
export function PasteSheet({ cards, onClose, onDeck }: { cards: ReadonlyMap<number, ArenaCard>; onClose: () => void; onDeck: (deck: SiteCard[]) => void }) {
  const [text, setText] = useState(""); const [problem, setProblem] = useState("");
  const use = (value: string) => {
    const path = value.match(/\d{8}[eh]?(?:-\d{8}[eh]?){7}/)?.[0]; const own = path ? parseDeckKey(path) : null; const keys = own ? null : parseDeckImport(value, [...cards.values()]);
    const deck = own ?? keys?.map((key): SiteCard => ({ id: [...cards.values()].find((card) => card.key === key)!.id, form: "base" }));
    if (!deck) { setProblem("Not a deck link"); return; }
    // Game links carry order but not forms: the first three slots take the special ones.
    onDeck(own ? deck : deck.map((card, index) => ({ id: card.id, form: index < 3 ? formsIn(cards.get(card.id), index)[0] ?? "base" : "base" })));
  };
  return <Sheet title="Paste a deck" onClose={onClose}><form className="stack" onSubmit={(event) => { event.preventDefault(); use(text); }}>
    <div className="cb-search"><input autoFocus value={text} onChange={(event) => { setText(event.target.value); setProblem(""); }} onPaste={(event) => { const value = event.clipboardData.getData("text"); if (value) { event.preventDefault(); setText(value); use(value); } }} placeholder="Deck link" aria-label="Deck link" autoComplete="off" /></div>
    {problem && <p className="loss small" role="alert">{problem}</p>}<button className="btn gold big" disabled={!text.trim()}>Open deck</button></form></Sheet>;
}
