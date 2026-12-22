import { useEffect, useMemo, useState } from "react";
import type { DeckShelf, ShelfPage, SiteDeck, SiteHome } from "@draft-royale/shared";
import { getJson, useApi } from "../../site/api";
import { deckIdentity } from "./deckForms";

/** Every deck on every shelf, loaded side by side so the first ones can be used while the rest arrive. */
export function useShelfDecks() {
  const home = useApi<SiteHome>("/api/site/home");
  const [pages, setPages] = useState<ReadonlyMap<string, ShelfPage>>(new Map()); const [pending, setPending] = useState(true);
  const shelves = home.data?.shelves;
  useEffect(() => {
    if (!shelves) return;
    let live = true; setPending(true);
    void Promise.allSettled(shelves.map((shelf) => getJson<ShelfPage>(`/api/site/decks/${encodeURIComponent(shelf.key)}`).then((page) => { if (live) setPages((known) => new Map(known).set(shelf.key, page)); }))).then(() => live && setPending(false));
    return () => { live = false; };
  }, [shelves]);
  const all = useMemo(() => {
    const seen = new Map<string, SiteDeck>();
    for (const shelf of shelves ?? []) for (const deck of pages.get(shelf.key)?.decks ?? []) {
      const key = deckIdentity(deck.cards); const known = seen.get(key);
      if (!known || (deck.stat?.games ?? 0) > (known.stat?.games ?? 0)) seen.set(key, deck);
    }
    return [...seen.values()];
  }, [shelves, pages]);
  return { shelves: shelves ?? [] as DeckShelf[], pages, all, loading: home.loading || (Boolean(shelves) && pending), error: home.error, retry: home.retry };
}
