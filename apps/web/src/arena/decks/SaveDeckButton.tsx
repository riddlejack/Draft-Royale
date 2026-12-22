import { Bookmark } from "lucide-react";
import type { SiteDeck } from "@draft-royale/shared";
import { useCards } from "../../site/cards";
import { toast } from "../../site/ui";
import { deckIdentity, definitionToSite, siteToDefinition } from "./deckForms";
import { removeDeck, saveDeck, useSavedDecks } from "./savedDecks";

/** Saves a deck to this browser, and to the account when signed in. Pressing it again takes the deck out. */
export function SaveDeckButton({ deck, small = false }: { deck: Pick<SiteDeck, "name" | "cards">; small?: boolean }) {
  const cards = useCards(); const saved = useSavedDecks();
  const byKey = new Map([...cards.values()].map((card) => [card.key, card])); const id = deckIdentity(deck.cards);
  const kept = saved.find((entry) => { const site = definitionToSite(entry, byKey, cards); return site && deckIdentity(site.cards) === id; });
  const toggle = () => {
    if (kept) { removeDeck(kept); toast("Removed"); return; }
    const next = siteToDefinition(deck, cards);
    if (next) { void saveDeck(next); toast("Saved"); } else toast("Could not save this deck");
  };
  return <button className={`btn${small ? " sm" : ""}`} aria-pressed={Boolean(kept)} onClick={toggle}><Bookmark size={16} fill={kept ? "currentColor" : "none"} />{kept ? "Saved" : "Save"}</button>;
}
