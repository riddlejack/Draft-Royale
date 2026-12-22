import { useState } from "react";
import type { Rival } from "@draft-royale/shared";
import { useApi } from "../api";
import { navigate, Link, tagPath } from "../router";
import { ago, Failure, PlayerSearch, Skeleton, toast } from "../ui";
import { count, score, Streak, Ticks, versusPath } from "./player-parts";

const lead = (rival: Rival) => rival.tally.wins - rival.tally.losses;
const state = (rival: Rival) => lead(rival) > 0 ? "ahead" : lead(rival) < 0 ? "behind" : "level";
const stateLabel = { ahead: "Ahead", behind: "Behind", level: "Even" } as const;

/** The most played rival gets the big panel; the rest share a grid. */
export function RivalCards({ tag, rivals }: { tag: string; rivals: readonly Rival[] }) {
  const feature = (rivals[0]?.tally.games ?? 0) >= 5;
  return <div className={`pl-rivals${feature ? " feature" : ""}`}>{rivals.map((rival) => <Link className={`panel pl-rival ${state(rival)}`} to={versusPath(tag, rival.tag)} key={rival.tag}>
    <span className="row spread"><b className="truncate pl-rival-name">{rival.name}</b><span className="small dim pl-rival-state">{stateLabel[state(rival)]}</span></span>
    <span className="pl-rival-score">{score(rival.tally)}</span>
    <Ticks results={rival.recent} />
    <span className="row spread small dim"><span>{ago(rival.lastAt)}</span><Streak value={rival.streak} /></span>
  </Link>)}</div>;
}

export function ComparePanel({ tag, title, big = false }: { tag: string; title: string; big?: boolean }) {
  return <div className={`panel pl-compare${big ? " big" : ""}`}><h2 className="h2">{title}</h2><PlayerSearch action="Compare" onPick={(other) => other.tag === tag ? toast("Pick a different player") : navigate(versusPath(tag, other.tag))} /></div>;
}

const SORTS = [["played", "Most played"], ["recent", "Latest"], ["ahead", "Ahead"], ["behind", "Behind"]] as const;
export function RivalsTab({ tag, compareTitle }: { tag: string; compareTitle: string }) {
  const { data, error, loading, retry } = useApi<{ rivals: Rival[] }>(`/api/players/${tagPath(tag)}/rivals`);
  const [sort, setSort] = useState<(typeof SORTS)[number][0]>("played"); const [text, setText] = useState("");
  if (loading) return <Skeleton height={76} count={6} />;
  if (error || !data) return error ? <Failure error={error} retry={retry} /> : null;
  const rivals = data.rivals;
  if (!rivals.length) return <ComparePanel tag={tag} title={compareTitle} big />;
  const ahead = rivals.filter((rival) => lead(rival) > 0); const behind = rivals.filter((rival) => lead(rival) < 0);
  const pool = sort === "ahead" ? [...ahead].sort((a, b) => lead(b) - lead(a)) : sort === "behind" ? [...behind].sort((a, b) => lead(a) - lead(b)) : sort === "recent" ? [...rivals].sort((a, b) => b.lastAt.localeCompare(a.lastAt)) : rivals;
  const find = text.trim().toLowerCase();
  const shown = pool.filter((rival) => !find || rival.name.toLowerCase().includes(find) || rival.tag.toLowerCase().includes(find));
  const total = { all: rivals.length, ahead: ahead.length, behind: behind.length };
  return <>
    <ComparePanel tag={tag} title={compareTitle} />
    <div className="pl-toolbar">
      <div className="chips" role="group" aria-label="Sort">{SORTS.map(([key, label]) => <button className="chip" key={key} aria-pressed={sort === key} onClick={() => setSort(key)}>{label}{(key === "ahead" || key === "behind") && <span className="pl-n">{total[key]}</span>}</button>)}</div>
      {rivals.length > 12 && <input className="pl-find" type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder="Find a rival" aria-label="Find a rival" />}
    </div>
    {shown.length ? <div className="pl-rival-list">{shown.map((rival) => <Link className={`pl-rival-row ${state(rival)}`} to={versusPath(tag, rival.tag)} key={rival.tag}>
      <span className="pl-rival-who"><b className="truncate">{rival.name}</b><span className="small dim">{count(rival.tally.games, "battle")} · {ago(rival.lastAt)}</span></span>
      <Ticks results={rival.recent} />
      <span className="pl-rival-run"><Streak value={rival.streak} /></span>
      <span className="pl-rival-end"><b>{score(rival.tally)}</b><span className="small dim">{stateLabel[state(rival)]}</span></span>
    </Link>)}</div> : <p className="dim">No rivals here</p>}
  </>;
}
