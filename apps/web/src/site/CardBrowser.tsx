import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Search, X } from "lucide-react";
import type { ArenaCard, CardFact, OwnedCard, SiteForm } from "@draft-royale/shared";
import { activeCount, costOf, countWith, FORMS, levelFits, matches, nameMatch, NO_FILTERS, RARITIES, sortCards, sortChoices, TOP_COST, TRAITS, TYPES, type CardFilters, type CardNumbers, type CardSort, type FilterGroup } from "./card-filters";
import { cardArt } from "./cards";
import { Menu, MultiMenu, OneMenu, SortMenu, type Direction } from "./filters";
import { percent } from "./ui";
import "./card-browser.css";

export interface CardBrowserProps {
  cards: readonly ArenaCard[];
  chosen: ReadonlySet<number>;
  onTap: (id: number) => void;
  owned?: ReadonlyMap<number, OwnedCard>; target?: number;
  /** Adds sorting by popularity and win rate. */
  numbers?: ReadonlyMap<number, CardNumbers>;
  /** Cards in another deck of the set, with that deck's number. A tap still works: it brings the card over. */
  taken?: ReadonlyMap<number, number>;
  /** Cards that cannot be used at all here. */
  blocked?: ReadonlySet<number>;
  /** Leaves out what does not fit, such as an empty Hero slot waiting for a card. `clear` lifts it. */
  only?: { label: string; test: (card: ArenaCard) => boolean; form?: SiteForm; clear: () => void } | null;
  /** A row of buttons under the filters, given the cards on show and whether that is a selection. */
  extra?: (shown: ReadonlySet<number>, filtered: boolean) => ReactNode;
  /** Shows a check on chosen cards and scrolls inside its own box. */
  boxed?: boolean;
}
const toggled = <T,>(list: readonly T[], value: T) => list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
const summary = (names: readonly string[]) => names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0];

/** Every card with search, filters and sorting. The builder, the duel set and the draft's card pool all use this one. */
export function CardBrowser({ cards, chosen, onTap, owned, target, numbers, taken, blocked, only, extra, boxed = false }: CardBrowserProps) {
  const [filters, setFilters] = useState<CardFilters>(NO_FILTERS); const [order, setOrder] = useState<[CardSort, Direction]>(["elixir", "asc"]); const [free, setFree] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // One handler for the life of the page, so a tap redraws only the cards that changed.
  const latest = useRef(onTap); latest.current = onTap; const press = useCallback((id: number) => latest.current(id), []);
  const set = (change: Partial<CardFilters>) => setFilters((now) => ({ ...now, ...change }));
  const sorts = useMemo(() => sortChoices({ levels: Boolean(owned), numbers: Boolean(numbers?.size) }), [owned, numbers]);
  const [sort, direction] = sorts.some((choice) => choice.value === order[0]) ? order : ["elixir", "asc"] as const;
  const sorted = useMemo(() => sortCards(cards, sort, direction, { owned, numbers }), [cards, sort, direction, owned, numbers]);
  // Cards that are filtered out stay on the page, hidden, so their pictures are there the moment they come back.
  const test = only?.test;
  const shown = useMemo(() => new Set(sorted.filter((card) => matches(card, filters, owned) && (!test || test(card)) && !(free && taken?.has(card.id))).map((card) => card.id)), [sorted, filters, owned, test, free, taken]);
  const active = activeCount(filters) + Number(Boolean(only)) + Number(free);
  const clear = () => { setFilters(NO_FILTERS); setFree(false); only?.clear(); };
  const choices = <T extends string>(group: FilterGroup, list: readonly (readonly [T, string])[]) => list.map(([value, label]) => ({ value, label, count: countWith(cards, filters, group, value, owned) }));
  const first = () => { const hit = sorted.filter((card) => shown.has(card.id)).sort((a, b) => (nameMatch(a.name, filters.text) ?? 9) - (nameMatch(b.name, filters.text) ?? 9))[0]; if (hit) onTap(hit.id); set({ text: "" }); };
  const traits = TRAITS.flatMap(({ group, label, choices: list }) => list.filter(([value]) => filters[group].includes(value)).map(([, name]) => group === "roles" ? name : group === "spell" ? `${name} spell` : `${label === "Moves" ? "" : label === "Hits" ? "Hits " : ""}${label === "Hits" ? name.toLowerCase() : name}`));
  const levels = useMemo(() => {
    if (!owned) return [];
    const count = (wanted: string) => cards.filter((card) => levelFits(owned.get(card.id)?.level ?? 0, wanted)).length;
    return [...["16", "15", "14", "13", "11"].map((value) => ({ value, label: value === "16" ? "16" : `${value} and up`, count: count(value) })).filter((choice, index, list) => choice.count > 0 && choice.count !== list[index - 1]?.count), { value: "none", label: "Not owned", count: count("none") }].filter((choice) => choice.count);
  }, [cards, owned]);
  return <section className={`cb${boxed ? " is-boxed" : ""}`} aria-label="Cards">
    <div className="cb-bar">
      <div className="cb-top">
        <label className="cb-search"><Search size={18} className="faint" /><input ref={input} value={filters.text} onChange={(event) => set({ text: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (filters.text.trim()) first(); } if (event.key === "Escape") set({ text: "" }); }} placeholder="Search" aria-label="Search cards" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="done" />
          <span className="cb-count" role="status" aria-label={`${shown.size} cards`}>{shown.size}</span>{filters.text && <button type="button" onClick={(event) => { event.preventDefault(); set({ text: "" }); input.current?.focus(); }} aria-label="Clear search"><X size={17} /></button>}</label>
        <SortMenu choices={sorts} value={sort} direction={direction} onChange={(value, way) => setOrder([value, way])} />
      </div>
      <div className="cb-filters">
        {active > 0 && <button type="button" className="chip cb-clear" onClick={clear} aria-label="Clear filters"><X size={16} />{active}</button>}
        <div className="cb-chips">
          {only && <button type="button" className="chip" aria-pressed="true" onClick={only.clear}>{only.label}<X size={14} /></button>}
          <Menu label="Elixir" value={summary([...filters.elixir].sort((a, b) => a - b).map((cost) => `${cost}${cost === TOP_COST ? "+" : ""} elixir`))}>{() => <div className="cb-costs">{Array.from({ length: TOP_COST }, (_, index) => index + 1).map((cost) => <button type="button" key={cost} aria-pressed={filters.elixir.includes(cost)} aria-label={`${cost}${cost === TOP_COST ? " or more" : ""} elixir`} onClick={() => set({ elixir: toggled(filters.elixir, cost) })}>{cost}{cost === TOP_COST ? "+" : ""}</button>)}</div>}</Menu>
          <MultiMenu label="Rarity" choices={choices("rarity", RARITIES)} value={filters.rarity} onChange={(rarity) => set({ rarity })} />
          <MultiMenu label="Type" choices={choices("type", TYPES)} value={filters.type} onChange={(type) => set({ type })} />
          <Menu label="Traits" value={summary(traits)} wide>{() => <div className="cb-traits">{TRAITS.map(({ group, label, choices: list }) => <div key={group} role="group" aria-label={label}><p>{label}</p><span>{choices(group, list).map(({ value, label: name, count }) => {
            const on = filters[group].includes(value); return <button type="button" key={value} className={count || on ? "" : "is-empty"} aria-pressed={on} onClick={() => set({ [group]: toggled<CardFact>(filters[group], value) })}>{name}<small>{count}</small></button>;
          })}</span></div>)}</div>}</Menu>
          <MultiMenu label="Evo · Hero" choices={choices("form", FORMS)} value={filters.form} onChange={(form) => set({ form })} />
          {levels.length > 0 && <OneMenu label="Level" none="Any level" choices={levels} value={filters.level} onChange={(level) => set({ level })} />}
          {taken && taken.size > 0 && <button type="button" className="chip" aria-pressed={free} onClick={() => setFree(!free)}>Unused</button>}
        </div>
      </div>
      {extra && <div className="cb-chips cb-extra">{extra(shown, active > 0 || Boolean(filters.text.trim()))}</div>}
    </div>
    <div className="cb-grid">{sorted.map((card, place) => { const number = numbers?.get(card.id); const level = owned ? owned.get(card.id)?.level ?? 0 : undefined;
      const form = only?.form ?? (filters.form.length === 1 && filters.form[0] !== "champion" ? filters.form[0] as SiteForm : "base");
      return <Tile key={card.id} card={card} first={place < 36} form={card.forms.some((entry) => entry.key === form) ? form : "base"} hidden={!shown.has(card.id)} on={chosen.has(card.id)} deck={taken?.get(card.id)} blocked={blocked?.has(card.id) ?? false} check={boxed} level={level} low={Boolean(target && level && level < target)}
        note={sort === "popular" ? number ? percent(number.usage, number.usage < .1 ? 1 : 0) : "0%" : sort === "wins" ? number?.winRate ? percent(number.winRate) : "–" : ""} onTap={press} />; })}</div>
    {cards.length > 0 && !shown.size && <div className="cb-none"><strong>No cards match</strong><button type="button" className="btn" onClick={clear}>Clear filters</button></div>}
  </section>;
}

/** The tiles are small, and all 124 pictures at the next size up are a megabyte. */
const smallest = (art: string) => art.replace("/cards/s/", "/cards/t/");
const Tile = memo(function Tile({ card, first, form, hidden, on, deck, blocked, check, level, low, note, onTap }: { card: ArenaCard; first: boolean; form: SiteForm; hidden: boolean; on: boolean; deck: number | undefined; blocked: boolean; check: boolean; level: number | undefined; low: boolean; note: string; onTap: (id: number) => void }) {
  const cost = costOf(card);
  return <button type="button" hidden={hidden} disabled={blocked} className={`cb-card${on ? " is-on" : ""}${deck ? " is-taken" : ""}${level === 0 ? " is-missing" : ""}`} aria-pressed={on} aria-label={`${card.name}${deck ? `, in deck ${deck}` : ""}`} onClick={() => onTap(card.id)} title={card.name}>
    <span className="cb-art"><img src={smallest(cardArt(card, form))} alt="" loading={first ? "eager" : "lazy"} fetchPriority={first ? undefined : "low"} decoding="async" draggable={false} /><b className="cb-cost">{cost ?? "?"}</b>{level !== undefined && <span className={`cb-level${low ? " low" : ""}`}>{level || "None"}</span>}{deck && <b className="cb-deck" data-deck={deck}>{deck}</b>}{check && on && <Check size={15} strokeWidth={3.5} className="cb-check" />}</span>
    <span className={`cb-name${note ? " is-note" : ""}`}>{note || card.name}</span>
  </button>;
});
