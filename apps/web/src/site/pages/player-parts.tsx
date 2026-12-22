import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, Swords, UserRound } from "lucide-react";
import type { ArchiveSpan, BattleResult, BattleRow, BattleSeat, CardRecord, PlayedDeck, Tally } from "@draft-royale/shared";
import { siteDeckKey } from "@draft-royale/shared";
import { Link, tagPath } from "../router";
import { ago, CardArt, compact, DeckCards, percent, winRate } from "../ui";
import "./player-page.css";

export const versusPath = (a: string, b: string) => `/vs/${tagPath(a)}/${tagPath(b)}`;
export const playerPath = (tag: string, tab = "") => `/p/${tagPath(tag)}${tab ? `/${tab}` : ""}`;
export const score = (tally: Tally) => `${compact(tally.wins)}–${compact(tally.losses)}`;
export const count = (value: number, one: string, many = `${one}s`) => `${compact(value)} ${value === 1 ? one : many}`;
export const whole = (value: number) => value.toLocaleString("en");
export function shortDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return date.toLocaleDateString("en", { timeZone: "UTC", month: "short", day: "numeric", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}
/** "May 24 – Jun 20", or one date when both ends fall on it. */
export const spanDates = ({ from, to }: ArchiveSpan) => shortDate(from) === shortDate(to) ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`;
/** What is left of a record once the archived battles are taken out of it. */
export const liveTally = (all: Tally, archive: ArchiveSpan | null): Tally => archive
  ? { games: all.games - archive.tally.games, wins: all.wins - archive.tally.wins, losses: all.losses - archive.tally.losses, draws: all.draws - archive.tally.draws } : all;
/** The live record and the archive side by side, each under its own dates. */
export function Spans({ all, since, archive }: { all: Tally; since: string | null; archive: ArchiveSpan | null }) {
  const live = liveTally(all, archive).games;
  return <span className="small dim pl-spans">{live > 0 && <span>Since {shortDate(since)} · {count(live, "battle")}</span>}{archive && <span>{spanDates(archive)} · {count(archive.tally.games, "battle")}</span>}</span>;
}
const RESULT = { win: "Win", loss: "Loss", draw: "Draw" } as const;
const tone = (tally: Tally) => tally.wins > tally.losses ? "win" : tally.losses > tally.wins ? "loss" : "draw";

/** Leagues in Ranked, lowest first. */
const LEAGUES = ["Master I", "Master II", "Master III", "Champion", "Grand Champion", "Royal Champion", "Ultimate Champion"];
export const leagueName = (league: number) => LEAGUES[league - 1] ?? `League ${league}`;

export function Section({ title, aside, children, className = "" }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`pl-section ${className}`}><div className="row spread"><h2 className="h2">{title}</h2>{aside}</div>{children}</section>;
}
export function Streak({ value }: { value: number }) {
  if (Math.abs(value) < 2) return null;
  return <span className={`tag pl-streak ${value > 0 ? "up" : "down"}`}>{value > 0 ? "Won" : "Lost"} {Math.abs(value)} in a row</span>;
}

/** Oldest on the left. Wins sit above the line and losses below, so the run reads without colour. */
export function Ticks({ results }: { results: readonly BattleResult[] }) {
  if (!results.length) return <span className="pl-ticks" />;
  return <span className="pl-ticks" role="img" aria-label={`Latest first: ${results.join(", ")}`}>{[...results].reverse().map((result, index) => <i key={index} className={result} />)}</span>;
}

/** The last battles as a chart: up for a win, down for a loss, as tall as the crown margin. Picking a bar names the battle under it. */
export function FormStrip({ battles, sides, onOpen }: { battles: readonly BattleRow[]; /** Names for both sides; without them the chart is one player's wins and losses. */ sides?: [string, string]; onOpen: (battle: BattleRow) => void }) {
  const shown = useMemo(() => [...battles].reverse(), [battles]);
  const [picked, setPicked] = useState<string | null>(null);
  const at = Math.max(0, picked ? shown.findIndex((battle) => battle.id === picked) : shown.length - 1);
  const battle = shown[at];
  if (!battle) return null;
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === "ArrowLeft" ? at - 1 : event.key === "ArrowRight" ? at + 1 : -1;
    if (next < 0 || next >= shown.length) return;
    event.preventDefault(); setPicked(shown[next]!.id); (event.currentTarget.children[next] as HTMLElement).focus();
  };
  const label = ({ result, crowns }: BattleRow) => {
    const [own, other] = crowns ?? [];
    const score = !crowns ? "" : sides && result !== "draw" ? ` ${Math.max(...crowns)}–${Math.min(...crowns)}` : ` ${own}–${other}`;
    return `${!sides || result === "draw" ? RESULT[result] : `${result === "win" ? sides[0] : sides[1]} won`}${score}`;
  };
  return <div className={`pl-form${sides ? " sides" : ""}`}>
    <div className="pl-form-plot" role="group" aria-label={`Last ${shown.length} battles`} onKeyDown={onKey}>
      {shown.map((row, index) => <button key={row.id} className={row.result} data-margin={row.crowns ? Math.min(3, Math.max(1, Math.abs(row.crowns[0] - row.crowns[1]))) : 1} aria-pressed={index === at} tabIndex={index === at ? 0 : -1}
        aria-label={`${label(row)}, ${row.opponents.map((seat) => seat.name).join(" and ")}, ${ago(row.at)}`} onMouseEnter={() => setPicked(row.id)} onFocus={() => setPicked(row.id)} onClick={() => setPicked(row.id)}><i /></button>)}
    </div>
    <button className="pl-form-caption" onClick={() => onOpen(battle)}>
      <b className={sides ? "" : battle.result}>{label(battle)}</b>
      {!sides && <span className="truncate">{battle.opponents.map((seat) => seat.name).join(" + ")}</span>}
      <span className="faint truncate">{battle.mode}</span><span className="faint">{ago(battle.at)}</span>
    </button>
  </div>;
}

/** Each kind of deck around an even record: right of the line is a winning record, left a losing one. */
export function Matchups({ rows }: { rows: { archetype: string; card: number | null; tally: Tally }[] }) {
  // Most records sit close to even, so the ends of the scale are the widest edge shown and never less than 25 points.
  const reach = Math.max(0.25, ...rows.map(({ tally }) => Math.abs(winRate(tally) - 0.5)));
  return <div className="pl-matchups">
    <div className="pl-matchup head" aria-hidden="true"><span /><span /><span className="pl-axis"><i>Losing</i><i>Winning</i></span><span /></div>
    {rows.map(({ archetype, card, tally }) => {
      const edge = winRate(tally) - 0.5;
      return <div className="pl-matchup" key={archetype} title={`${archetype}: ${percent(winRate(tally))} of ${tally.games}`}>
        <span className="pl-matchup-art">{card !== null && <CardArt card={{ id: card, form: "base" }} />}</span>
        <span className="truncate">{archetype}</span>
        <span className="pl-diverge" role="img" aria-label={`${percent(winRate(tally))} win rate`}>{edge !== 0 && <i className={edge > 0 ? "win" : "loss"} style={{ width: `${Math.abs(edge) / reach * 50}%` }} />}</span>
        <b>{score(tally)}</b>
      </div>;
    })}
  </div>;
}

export function CardWall({ records, small = false }: { records: readonly CardRecord[]; small?: boolean }) {
  return <div className={`pl-wall${small ? " small" : ""}`}>{records.map(({ card, tally }) => <div key={card.id} className="pl-wall-card"><CardArt card={card} /><b className={tone(tally)}>{score(tally)}</b></div>)}</div>;
}

export function PlayedDeckRow({ played, owned }: { played: PlayedDeck; owned?: Parameters<typeof DeckCards>[0]["owned"] }) {
  const { deck, tally } = played;
  return <Link className="panel pl-played" to={`/deck/${deck.key}`}>
    <span className="row spread"><b className="truncate">{deck.name}</b><span className="row pl-record"><b className={tone(tally)}>{score(tally)}</b>{tally.games >= 5 && <span className="dim small">{percent(winRate(tally))}</span>}</span></span>
    <DeckCards cards={deck.cards} owned={owned} />
  </Link>;
}

const names = (seats: readonly BattleSeat[]) => seats.map((seat) => seat.name).join(" + ");
/** With `sides` the row belongs to a rivalry: it names the winner and wears that side's colour. */
export function BattleItem({ battle, open, onToggle, sides }: { battle: BattleRow; open: boolean; onToggle: () => void; sides?: [string, string] }) {
  const [mine, ...mates] = battle.team; const theirs = battle.opponents[0];
  if (!mine || !theirs) return null;
  const change = battle.trophyChange;
  const title = !sides ? names(battle.opponents) : battle.result === "draw" ? "Draw" : `${battle.result === "win" ? sides[0] : sides[1]} won`;
  const mode = `${battle.mode}${mates.length ? ` with ${names(mates)}` : ""}`;
  return <article className={`pl-battle ${battle.result}${sides ? " sides" : ""}${open ? " open" : ""}`} id={`battle-${battle.id}`}>
    <button className="pl-battle-row" onClick={onToggle} aria-expanded={open} aria-label={`${sides ? title : `${RESULT[battle.result]}, ${title}`}, ${battle.crowns ? `${battle.crowns[0]} to ${battle.crowns[1]}, ` : ""}${battle.mode}, ${ago(battle.at)}`}>
      <span className="pl-battle-who"><b className="truncate">{title}</b><span className="small dim truncate">{mode}</span></span>
      <span className="pl-battle-deck"><DeckCards cards={mine.cards} /></span>
      <span className="pl-battle-score">{battle.crowns && <b>{battle.crowns[0]}–{battle.crowns[1]}</b>}{!sides && <span className={battle.result}>{RESULT[battle.result]}</span>}</span>
      <span className="pl-battle-deck"><DeckCards cards={theirs.cards} /></span>
      <span className="pl-battle-when small faint">{sides ? new Date(battle.at).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }) : ago(battle.at)}{change && !sides ? <b className={change > 0 ? "win" : "loss"}>{change > 0 ? "+" : "−"}{Math.abs(change)}</b> : null}</span>
      <ChevronDown size={18} className="pl-battle-more faint" />
    </button>
    {open && <div className="pl-battle-detail">{[...battle.team, ...battle.opponents].map((seat, index) => <div className="pl-seat" key={seat.tag}>
      <div className="row spread"><Link to={playerPath(seat.tag)} className="truncate"><b>{seat.name}</b></Link><span className="small dim">{seat.level !== null && `Level ${seat.level}`}</span></div>
      <DeckCards cards={seat.cards} />
      <div className="row wrap">
        {seat.cards.length === 8 && <Link className="btn sm" to={`/deck/${siteDeckKey(seat.cards)}`}>View deck</Link>}
        {index >= battle.team.length && !sides && <Link className="btn sm" to={versusPath(mine.tag, seat.tag)}><Swords size={15} />Rivalry</Link>}
        {index > 0 && <Link className="btn sm" to={playerPath(seat.tag)}><UserRound size={15} />Profile</Link>}
      </div>
    </div>)}</div>}
  </article>;
}
