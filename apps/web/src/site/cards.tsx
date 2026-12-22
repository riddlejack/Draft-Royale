import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ArenaCard, ArenaCatalogResponse, SiteCard, SiteDeck } from "@draft-royale/shared";
import { buildClashRoyaleDeckLink, isFixedArenaElixirCost } from "@draft-royale/shared";
import { getArenaCatalog } from "../arena/client";
import { readBoot } from "./boot";

const Catalog = createContext<ReadonlyMap<number, ArenaCard>>(new Map());
const CATALOG_FRESH_MS = 300_000;
export function CatalogProvider({ children }: { children: ReactNode }) {
  const [{ cards }, setCatalog] = useState<Pick<ArenaCatalogResponse, "cards"> & { version?: string }>(() => readBoot()?.catalog ?? { cards: [] });
  useEffect(() => {
    const boot = readBoot();
    if (boot && Math.abs(Date.now() - boot.at) < CATALOG_FRESH_MS) return;
    let live = true; let timer: ReturnType<typeof setTimeout>;
    const load = (wait: number) => void getArenaCatalog().then((value) => { if (live) setCatalog((before) => before.version === value.version ? before : value); }, () => { if (live) timer = setTimeout(() => load(Math.min(8000, wait * 2)), wait); });
    load(1000);
    return () => { live = false; clearTimeout(timer); };
  }, []);
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  return <Catalog value={byId}>{children}</Catalog>;
}
export const useCards = () => useContext(Catalog);

/** Card pictures by name: 200 pixels wide for a card in a deck, 120 for the tiny ones in fans and rows. */
export const smallArt = (key: string) => `/assets/placeholder-card.svg#${key}`;
export const tinyArt = (key: string) => `/assets/placeholder-card.svg#${key}`;
export function cardArt(card: ArenaCard | undefined, form: SiteCard["form"] = "base") {
  if (!card) return "/assets/placeholder-card.svg";
  return (card.forms.find((entry) => entry.key === form) ?? card.forms[0])?.asset ?? "/assets/placeholder-card.svg";
}
export function cardName(card: ArenaCard | undefined, form: SiteCard["form"] = "base") {
  if (!card) return "Card";
  return form === "evolution" ? `Evo ${card.name}` : form === "hero" ? `Hero ${card.name}` : card.name;
}
export const elixirOf = (card: ArenaCard | undefined) => card && isFixedArenaElixirCost(card.elixir) ? card.elixir : null;
export function gameLink(deck: Pick<SiteDeck, "cards">) { try { return buildClashRoyaleDeckLink(deck.cards.map((card) => card.id)); } catch { return ""; } }
