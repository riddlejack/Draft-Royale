import { useCallback, useEffect, useRef, useState } from "react";
import type { BattlePageResult, BattleRow, Tally } from "@draft-royale/shared";
import { getJson, type SiteApiError } from "../api";
import { tagPath } from "../router";
import { compact, Empty, Failure, Skeleton } from "../ui";
import { BattleItem, score, shortDate } from "./player-parts";

const dayKey = (value: string) => new Date(value).toDateString();
function dayLabel(value: string) {
  const date = new Date(value); const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Today";
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return "Yesterday";
  return date.toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}
function dayTally(rows: readonly BattleRow[]): Tally {
  const wins = rows.filter((row) => row.result === "win").length; const losses = rows.filter((row) => row.result === "loss").length;
  return { games: rows.length, wins, losses, draws: rows.length - wins - losses };
}

/** The stretch between the archive and the battles this site has seen, which nothing here covers. */
function gapBefore(days: readonly BattleRow[][], index: number): string | null {
  const newer = days[index - 1]?.at(-1); const older = days[index]![0]!;
  return newer && !newer.archived && older.archived ? `${shortDate(older.at)} – ${shortDate(newer.at)}` : null;
}

/** Battles by day with "More". `first` skips the first request when a page already has the newest ones. */
export function BattleList({ tag, vs, sides, mode, first, openId }: { tag: string; vs?: string; sides?: [string, string]; mode?: string | null; first?: BattlePageResult; openId?: string | null }) {
  const [rows, setRows] = useState<BattleRow[]>(first?.battles ?? []); const [next, setNext] = useState<string | null>(first?.next ?? null);
  const [status, setStatus] = useState<"loading" | "idle" | "error">(first ? "idle" : "loading"); const [error, setError] = useState<SiteApiError | null>(null);
  const [open, setOpen] = useState<string | null>(openId ?? null); const live = useRef(true); const landed = useRef(false);
  const load = useCallback((before: string | null) => {
    const query = new URLSearchParams({ ...(mode ? { mode } : {}), ...(vs ? { vs } : {}), ...(before ? { before } : {}) }).toString();
    setStatus("loading");
    getJson<BattlePageResult>(`/api/players/${tagPath(tag)}/battles${query ? `?${query}` : ""}`).then((page) => {
      if (!live.current) return;
      setRows((known) => { const seen = new Set(before ? known.map((row) => row.id) : []); return [...(before ? known : []), ...page.battles.filter((row) => !seen.has(row.id))]; });
      setNext(page.next); setStatus("idle");
    }, (problem: SiteApiError) => { if (live.current) { setError(problem); setStatus("error"); } });
  }, [tag, mode, vs]);
  useEffect(() => { live.current = true; if (!first) load(null); return () => { live.current = false; }; }, [load, first]);
  useEffect(() => { if (openId) setOpen(openId); landed.current = false; }, [openId]);
  useEffect(() => {
    if (!openId || landed.current || !rows.length) return;
    const row = document.getElementById(`battle-${openId}`);
    if (row) { landed.current = true; row.scrollIntoView({ block: "center" }); }
  }, [openId, rows]);
  if (!rows.length) return status === "loading" ? <div className="stack"><Skeleton height={84} count={6} /></div> : status === "error" && error ? <Failure error={error} retry={() => load(null)} /> : <Empty title="No battles yet" />;
  const days: BattleRow[][] = [];
  for (const row of rows) { const last = days.at(-1); if (last && dayKey(last[0]!.at) === dayKey(row.at)) last.push(row); else days.push([row]); }
  return <div className="pl-days">
    {days.map((day, index) => <section key={dayKey(day[0]!.at)} className="stack" style={{ gap: 6 }}>
      {gapBefore(days, index) && <p className="pl-gap small faint">Gap · {gapBefore(days, index)}</p>}
      <div className="row spread pl-day"><h3>{dayLabel(day[0]!.at)}</h3>{(index < days.length - 1 || !next) && <span className="small dim">{score(dayTally(day))}</span>}</div>
      {day.map((battle) => <BattleItem key={battle.id} battle={battle} open={open === battle.id} onToggle={() => setOpen(open === battle.id ? null : battle.id)} sides={sides} />)}
    </section>)}
    {status === "error" && error && <p className="small loss" role="alert">{error.message}</p>}
    {next && <button className="btn" disabled={status === "loading"} onClick={() => load(next)}>{status === "loading" ? "Loading" : status === "error" ? "Try again" : "More battles"}</button>}
  </div>;
}

export function BattlesTab({ tag, modes, total }: { tag: string; modes: { mode: string; tally: Tally }[]; total: number }) {
  const [mode, setMode] = useState<string | null>(null);
  const [openId, setOpenId] = useState(() => new URLSearchParams(window.location.search).get("battle"));
  const choose = (next: string | null) => { setOpenId(null); setMode(next); };
  return <>
    {modes.length > 1 && <div className="chips pl-wrap" role="group" aria-label="Mode">
      <button className="chip" aria-pressed={!mode} onClick={() => choose(null)}>All <span className="pl-n">{compact(total)}</span></button>
      {modes.map((entry) => <button className="chip" key={entry.mode} aria-pressed={mode === entry.mode} onClick={() => choose(entry.mode)}>{entry.mode} <span className="pl-n">{compact(entry.tally.games)}</span></button>)}
    </div>}
    <BattleList key={mode ?? "all"} tag={tag} mode={mode} openId={openId} />
  </>;
}
