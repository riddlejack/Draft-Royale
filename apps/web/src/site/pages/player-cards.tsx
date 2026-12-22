import { useMemo, useState } from "react";
import type { ArenaCard, OwnedCard, SiteCard } from "@draft-royale/shared";
import { cardName, useCards } from "../cards";
import { CardArt, Empty, ownedMap, Skeleton, Stat } from "../ui";

type Filter = "all" | "missing" | "evolution" | "hero" | "common" | "rare" | "epic" | "legendary" | "champion";
const RARITIES = [["common", "Common"], ["rare", "Rare"], ["epic", "Epic"], ["legendary", "Legendary"], ["champion", "Champion"]] as const;
const hasForm = (card: ArenaCard, form: "evolution" | "hero") => card.forms.some((entry) => entry.key === form);
export const averageLevel = (cards: readonly OwnedCard[]) => cards.length ? cards.reduce((sum, card) => sum + card.level, 0) / cards.length : 0;

export function CardsTab({ cards }: { cards: OwnedCard[] }) {
  const catalog = useCards(); const [filter, setFilter] = useState<Filter>("all"); const [level, setLevel] = useState<number | null>(null);
  const owned = useMemo(() => ownedMap(cards)!, [cards]);
  const all = useMemo(() => [...catalog.values()], [catalog]);
  if (!all.length) return <Skeleton height={120} count={4} />;
  const mine = all.flatMap((card) => owned.get(card.id) ?? []);
  const evolutions = all.filter((card) => hasForm(card, "evolution")); const heroes = all.filter((card) => hasForm(card, "hero"));
  const missing = all.length - mine.length;
  const top = Math.max(16, ...mine.map((card) => card.level)); const low = Math.min(top - 3, ...mine.map((card) => card.level));
  const levels = Array.from({ length: top - low + 1 }, (_, index) => top - index).map((value) => ({ value, n: mine.filter((card) => card.level === value).length }));
  const most = Math.max(1, ...levels.map(({ n }) => n));
  const form: SiteCard["form"] = filter === "evolution" || filter === "hero" ? filter : "base";
  const shown = all.filter((card) => {
    const have = owned.get(card.id);
    if (level !== null && have?.level !== level) return false;
    return filter === "all" || (filter === "missing" ? !have : form !== "base" ? hasForm(card, form) : card.rarity.toLowerCase() === filter);
  });
  const groups = new Map<number, ArenaCard[]>();
  for (const card of shown) { const at = owned.get(card.id)?.level ?? 0; groups.set(at, [...(groups.get(at) ?? []), card]); }
  const unlocked = (card: ArenaCard) => { const have = owned.get(card.id); return form === "evolution" ? have?.evolution : form === "hero" ? have?.hero : true; };
  const chip = (key: Filter, label: string, n: string | number) => <button className="chip" key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); if (key === "missing") setLevel(null); }}>{label} <span className="pl-n">{n}</span></button>;
  return <>
    <div className="panel pl-collection">
      <div className="pl-collection-stats"><Stat value={<>{mine.length}<small>/{all.length}</small></>} label="Cards" /><Stat value={averageLevel(mine).toFixed(1)} label="Average level" /><Stat value={<>{evolutions.filter((card) => owned.get(card.id)?.evolution).length}<small>/{evolutions.length}</small></>} label="Evolutions" /><Stat value={<>{heroes.filter((card) => owned.get(card.id)?.hero).length}<small>/{heroes.length}</small></>} label="Heroes" /></div>
      <div className="pl-levels" role="group" aria-label="Cards at each level">{levels.map(({ value, n }) => <button key={value} disabled={!n} aria-pressed={level === value} aria-label={`Level ${value}, ${n} cards`} onClick={() => { setLevel(level === value ? null : value); if (filter === "missing") setFilter("all"); }}>
        <span className="pl-level-n">{n || ""}</span><span className="pl-level-bar"><i style={{ height: `${n / most * 100}%` }} /></span><b>{value}</b>
      </button>)}</div>
    </div>
    <div className="chips pl-wrap" role="group" aria-label="Filter">
      {chip("all", "All", all.length)}{missing > 0 && chip("missing", "Missing", missing)}{chip("evolution", "Evolutions", evolutions.length)}{chip("hero", "Heroes", heroes.length)}
      {RARITIES.map(([key, label]) => chip(key, label, all.filter((card) => card.rarity.toLowerCase() === key).length))}
    </div>
    {!shown.length && <Empty title="No cards here"><button className="btn" onClick={() => { setFilter("all"); setLevel(null); }}>Show all</button></Empty>}
    {[...groups].sort(([a], [b]) => b - a).map(([value, list]) => <section className="stack" key={value}>
      <h2 className="h2 pl-level-title">{value ? `Level ${value}` : "Missing"} <span className="dim small">{list.length}</span></h2>
      <div className="pl-cards">{list.sort((a, b) => Number(Boolean(unlocked(b))) - Number(Boolean(unlocked(a))) || a.name.localeCompare(b.name)).map((card) => {
        const have = owned.get(card.id);
        return <div className="pl-owned" key={card.id}>
          <CardArt card={{ id: card.id, form }} owned={form === "base" && have ? undefined : owned} />
          {form === "base" && have && (have.evolution || have.hero) && <span className="pl-forms" role="img" aria-label={[have.evolution && "Evolution unlocked", have.hero && "Hero unlocked"].filter(Boolean).join(", ")}>{have.evolution && <i className="evo">E</i>}{have.hero && <i className="hero">H</i>}</span>}
          <span className="pl-owned-name">{cardName(card)}</span>
        </div>;
      })}</div>
    </section>)}
  </>;
}
