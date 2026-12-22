import { useMemo } from "react";
import type { ArenaCard } from "@draft-royale/shared";
import { CardBrowser } from "../../site/CardBrowser";

export interface CardPickerProps { cards: readonly ArenaCard[]; selectedKeys: readonly string[]; onSelectedKeysChange: (next: string[]) => void; /** Cards the other rules leave out. */ disabledKeys?: readonly string[] }

/** The draft's card pool, card by card. */
export function CardPicker({ cards, selectedKeys, onSelectedKeysChange, disabledKeys = [] }: CardPickerProps) {
  const byKey = useMemo(() => new Map(cards.map((card) => [card.key, card])), [cards]);
  const ids = (keys: readonly string[]) => new Set(keys.flatMap((key) => byKey.get(key)?.id ?? []));
  const chosen = useMemo(() => ids(selectedKeys), [byKey, selectedKeys]); const blocked = useMemo(() => ids(disabledKeys), [byKey, disabledKeys]);
  const toggle = (id: number) => { const key = cards.find((card) => card.id === id)?.key; if (key) onSelectedKeysChange(selectedKeys.includes(key) ? selectedKeys.filter((entry) => entry !== key) : [...selectedKeys, key]); };
  // With a filter on, one tap keeps or drops everything it shows.
  const bulk = (shown: ReadonlySet<number>, filtered: boolean) => {
    const here = cards.filter((card) => shown.has(card.id) && !blocked.has(card.id)).map((card) => card.key); const on = here.some((key) => chosen.has(byKey.get(key)!.id)); if (!here.length) return null;
    return <>{filtered && <button type="button" className="chip" onClick={() => onSelectedKeysChange(here)}>Only these</button>}
      <button type="button" className="chip" onClick={() => onSelectedKeysChange(on ? selectedKeys.filter((key) => !shown.has(byKey.get(key)?.id ?? 0)) : [...selectedKeys, ...here])}>{on ? "Remove" : "Add"} {filtered ? "these" : "all"}</button></>;
  };
  return <CardBrowser cards={cards} chosen={chosen} blocked={blocked} onTap={toggle} boxed extra={bulk} />;
}
