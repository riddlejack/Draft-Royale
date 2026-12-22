import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight, Swords, UserRoundPlus } from "lucide-react";
import type { BattleRow, PlayerPage, Rival, Tally, VersusPage as VersusData } from "@draft-royale/shared";
import { useApi } from "../api";
import { cleanTag, rememberPlayer, useMe, useRecentPlayers } from "../me";
import { Link, navigate, tagPath } from "../router";
import { compact, DeckCards, Empty, Failure, ownedMap, percent, PlayerSearch, ShareButton, Sheet, Skeleton, toast, winRate } from "../ui";
import { BattleList } from "./player-battles";
import { averageLevel } from "./player-cards";
import { CardWall, count, FormStrip, liveTally, playerPath, PlayedDeckRow, score, Section, shortDate, spanDates, versusPath, whole } from "./player-parts";
import "./versus-page.css";

type Side = VersusData["a"];

export default function VersusPage({ a: rawA = "", b: rawB = "" }: { a?: string; b?: string }) {
  const a = cleanTag(rawA); const b = cleanTag(rawB); const me = useMe();
  const { data, error, retry } = useApi<VersusData>(a && b && a !== b ? `/api/players/${tagPath(a)}/vs/${tagPath(b)}` : null);
  const [choosing, setChoosing] = useState(false); const [openId, setOpenId] = useState<string | null>(null);
  const first = useMemo(() => data ? { battles: data.battles, next: data.tally.games > data.battles.length ? String(Date.parse(data.battles.at(-1)!.at)) : null } : undefined, [data]);
  useEffect(() => {
    if (!data) return;
    // The other player is the one worth finding again.
    for (const player of [data.a, data.b]) if (player.tag !== me?.tag) rememberPlayer({ tag: player.tag, name: player.name });
    const timer = setTimeout(() => { document.title = `${data.a.name} vs ${data.b.name} · Draft Royale`; });
    return () => clearTimeout(timer);
  }, [data, me?.tag]);

  if (!a || !b || a === b || error) {
    const known = a ?? b;
    const broken = !a || !b || a === b || error?.status === 404 || error?.status === 400;
    return <main className="page"><div className="pl-lost">{!broken && error ? <Failure error={error} retry={retry} />
      : <Empty title={error?.message ?? (a && a === b ? "Pick two different players" : "That is not a player tag")}>{known ? <OpponentSearch a={known} /> : <Link className="btn gold" to="/">Home</Link>}</Empty>}</div></main>;
  }
  if (!data) return <main className="page" aria-busy="true"><Skeleton height={420} /><Skeleton height={180} count={2} /></main>;

  const sides: [string, string] = [data.a.name, data.b.name];
  const { tally, archive } = data; const met = tally.games > 0;
  const seen = liveTally(tally, archive).games; const recent = data.battles.filter((battle) => !battle.archived).slice(0, 30);
  const openBattle = (battle: BattleRow) => { setOpenId(battle.id); document.getElementById(`battle-${battle.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }); };
  const aDecks = data.aDecks.slice(0, 3); const bDecks = data.bDecks.slice(0, 3);
  const aCards = data.aCards.filter(({ tally: card }) => card.wins > card.losses).slice(0, 4); const bCards = data.bCards.filter(({ tally: card }) => card.wins > card.losses).slice(0, 4);
  return <main className="page">
    <section className={`vs-poster${met ? "" : " new"}`}>
      <div className="vs-names"><Name side={data.a} at="a" /><span className="vs-mark" aria-hidden="true">VS</span><Name side={data.b} at="b" /></div>
      {met ? <>
        <p className="vs-score" aria-label={`${data.a.name} ${tally.wins}, ${data.b.name} ${tally.losses}`}><b>{tally.wins}</b><i /><b>{tally.losses}</b></p>
        <Split tally={tally} tall />
        <div className="vs-verdict"><p className="vs-lead">{verdict(data)}</p>{Math.abs(data.streak) >= 2 && <span className="tag vs-streak">{data.streak > 0 ? data.a.name : data.b.name} won {Math.abs(data.streak)} in a row</span>}</div>
        <div className="vs-facts">
          {seen > 0 && <Fact label={archive ? `Crowns since ${shortDate(data.since)}` : "Crowns"}>{compact(data.crowns[0])}–{compact(data.crowns[1])}</Fact>}
          {tally.draws > 0 && <Fact label={tally.draws === 1 ? "Draw" : "Draws"}>{tally.draws}</Fact>}
          <Fact label="Battles">{compact(tally.games)}</Fact>
          {!archive ? <Fact label="Since">{shortDate(data.since)}</Fact> : <>{seen > 0 && <Fact label={`Since ${shortDate(data.since)}`}>{compact(seen)}</Fact>}<Fact label={spanDates(archive)}>{compact(archive.tally.games)}</Fact></>}
        </div>
        {recent.length > 1 && <FormStrip battles={recent} sides={sides} onOpen={openBattle} />}
      </> : <p className="vs-lead">No battles on record</p>}
      <div className="vs-actions">
        <Link className="btn gold big" to="/draft"><Swords size={19} />Draft them</Link>
        <ShareButton path={versusPath(a, b)} image={`/og/vs/${tagPath(a)}/${tagPath(b)}.png`} title={`${data.a.name} vs ${data.b.name}`} />
        <button className="btn" onClick={() => setChoosing(true)}><UserRoundPlus size={16} />New rival</button>
        <button className="btn icon" onClick={() => navigate(versusPath(b, a), { replace: true })} aria-label="Swap sides" title="Swap sides"><ArrowLeftRight size={17} /></button>
      </div>
    </section>

    {!met && <SideBySide a={data.a} b={data.b} />}

    {met && data.byMode.length > 1 && <Section title="By mode"><div className="panel vs-modes">{data.byMode.map(({ mode, tally: modeTally }) => <div key={mode}><b>{modeTally.wins}</b><span><span className="small dim">{mode}</span><Split tally={modeTally} /></span><b>{modeTally.losses}</b></div>)}</div></Section>}

    {(aCards.length > 0 || bCards.length > 0) && <Section title="Killer cards"><div className="vs-pair">
      {aCards.length > 0 && <div className="panel vs-side a"><h3 className="truncate">{data.a.name}</h3><CardWall records={aCards} small /></div>}
      {bCards.length > 0 && <div className="panel vs-side b"><h3 className="truncate">{data.b.name}</h3><CardWall records={bCards} small /></div>}
    </div></Section>}

    {(aDecks.length > 0 || bDecks.length > 0) && <Section title="Decks used"><div className="vs-pair">
      {aDecks.length > 0 && <div className="vs-decks a"><h3 className="truncate">{data.a.name}</h3>{aDecks.map((played) => <PlayedDeckRow key={played.deck.key} played={played} />)}</div>}
      {bDecks.length > 0 && <div className="vs-decks b"><h3 className="truncate">{data.b.name}</h3>{bDecks.map((played) => <PlayedDeckRow key={played.deck.key} played={played} />)}</div>}
    </div></Section>}

    {data.together.games > 0 && <section className="panel vs-together"><div><h2 className="h2">As teammates</h2><span className="small dim">{count(data.together.games, "battle")}</span></div><b>{score(data.together)}</b>{data.together.games >= 5 && <span className="dim">{percent(winRate(data.together))} wins</span>}</section>}
    {met && <SideBySide a={data.a} b={data.b} />}
    {met && <Section title="Every battle" className="vs-battles"><BattleList tag={a} vs={b} sides={sides} first={first} openId={openId} /></Section>}

    {choosing && <Sheet title="New rival" onClose={() => setChoosing(false)}><OpponentSearch a={me && me.tag === b ? b : a} exclude={me && me.tag === b ? a : b} onDone={() => setChoosing(false)} /></Sheet>}
  </main>;
}

function verdict({ a, b, tally }: VersusData) {
  const gap = tally.wins - tally.losses;
  return gap ? <><b className={gap > 0 ? "a" : "b"}>{gap > 0 ? a.name : b.name}</b> leads by {Math.abs(gap)}</> : "All square";
}
function Name({ side, at }: { side: Side; at: "a" | "b" }) { return <Link className={`vs-name ${at}${side.name.length > 9 ? " long" : ""}`} to={playerPath(side.tag)}><b>{side.name}</b><span className="truncate">{side.clan ?? side.tag}</span></Link>; }
function Fact({ label, children }: { label: string; children: ReactNode }) { return <div><b>{children}</b><span>{label}</span></div>; }
function Split({ tally, tall = false }: { tally: Tally; tall?: boolean }) {
  return <span className={`vs-split${tall ? " tall" : ""}`} aria-hidden="true">{tally.wins > 0 && <i className="a" style={{ flexGrow: tally.wins }} />}{tally.draws > 0 && <i className="d" style={{ flexGrow: tally.draws }} />}{tally.losses > 0 && <i className="b" style={{ flexGrow: tally.losses }} />}</span>;
}

/** Someone new to compare with: search, players opened before, and rivals already on record. */
function OpponentSearch({ a, exclude, onDone }: { a: string; exclude?: string; onDone?: () => void }) {
  const recent = useRecentPlayers(); const { data } = useApi<{ rivals: Rival[] }>(`/api/players/${tagPath(a)}/rivals`);
  const pick = (other: { tag: string }) => { if (other.tag === a) { toast("Pick a different player"); return; } onDone?.(); navigate(versusPath(a, other.tag)); };
  const seen = new Set([a, exclude]);
  const suggestions = [...(data?.rivals ?? []).map((rival) => ({ tag: rival.tag, name: rival.name, note: score(rival.tally) })), ...recent.map((player) => ({ ...player, note: "" }))]
    .filter((player) => !seen.has(player.tag) && seen.add(player.tag)).slice(0, 7);
  return <div className="stack" style={{ width: "100%" }}><PlayerSearch action="Compare" onPick={pick} autoFocus />
    {suggestions.length > 0 && <div className="vs-suggest">{suggestions.map((player) => <button key={player.tag} onClick={() => pick(player)}><b className="truncate">{player.name}</b><span className="dim">{player.note}</span></button>)}</div>}
  </div>;
}

function usePair(a: string, b: string) {
  const one = useApi<PlayerPage>(`/api/players/${tagPath(a)}`); const two = useApi<PlayerPage>(`/api/players/${tagPath(b)}`);
  return useMemo((): [PlayerPage, PlayerPage] | "failed" | null => {
    if (one.error || two.error) return "failed";
    if (!one.data || !two.data) return null;
    // Two players met in a battle may still be waiting for their profiles.
    if (one.data.player.cards.length && two.data.player.cards.length) return [one.data, two.data];
    return one.refreshing || two.refreshing ? null : "failed";
  }, [one.data, one.error, one.refreshing, two.data, two.error, two.refreshing]);
}
const recentTally = ({ overall, archive }: PlayerPage) => liveTally(overall, archive);
function SideBySide({ a, b }: { a: Side; b: Side }) {
  const pair = usePair(a.tag, b.tag);
  const owned = useMemo(() => pair && pair !== "failed" ? pair.map((page) => ownedMap(page.player.cards)) : [], [pair]);
  if (pair === "failed") return null;
  if (!pair) return <Skeleton height={260} />;
  const rows: { label: string; value: (page: PlayerPage) => number; show?: (value: number, page: PlayerPage) => ReactNode }[] = [
    { label: "Trophies", value: ({ player }) => player.trophies, show: whole },
    { label: "Best trophies", value: ({ player }) => player.bestTrophies, show: whole },
    { label: "Recent win rate", value: (page) => winRate(recentTally(page)), show: (value, page) => recentTally(page).games ? <>{percent(value)} <small>{count(recentTally(page).games, "battle")}</small></> : "–" },
    { label: "Lifetime wins", value: ({ player }) => player.lifetime.wins },
    { label: "Three crowns", value: ({ player }) => player.lifetime.threeCrowns },
    { label: "Average card level", value: ({ player }) => Math.round(averageLevel(player.cards) * 10) / 10, show: (value) => value.toFixed(1) },
    { label: "Evolutions", value: ({ player }) => player.cards.filter((card) => card.evolution).length },
    { label: "Heroes", value: ({ player }) => player.cards.filter((card) => card.hero).length },
  ];
  return <Section title="Side by side"><div className="panel vs-compare">
    <div className="vs-compare-row head"><b className="a truncate">{a.name}</b><span /><b className="b truncate">{b.name}</b></div>
    {rows.map(({ label, value, show = compact }) => {
      const [one, two] = [value(pair[0]), value(pair[1])];
      return <div className="vs-compare-row" key={label}><span className={one > two ? "best a" : ""}>{show(one, pair[0])}</span><span className="small dim">{label}</span><span className={two > one ? "best b" : ""}>{show(two, pair[1])}</span></div>;
    })}
    <div className="vs-compare-decks">{pair.map((page, index) => page.player.currentDeck.length > 0 && <DeckCards key={page.player.tag} cards={page.player.currentDeck} owned={owned[index]} four />)}</div>
  </div></Section>;
}
