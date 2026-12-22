import { useEffect, useMemo } from "react";
import { ChevronRight, RefreshCw, Swords, UserCheck } from "lucide-react";
import type { BattleRow, PlayerDecks, PlayerPage as PlayerData } from "@draft-royale/shared";
import { siteDeckKey, targetLevel } from "@draft-royale/shared";
import { useApi } from "../api";
import { useCards } from "../cards";
import { DeckFixes } from "../DeckFixes";
import { cleanTag, readMe, rememberPlayer, seenPlayer, setMe, useMe, useRecentPlayers } from "../me";
import { Link, navigate, tagPath } from "../router";
import { ago, DeckCards, DeckTile, Empty, Failure, openPlayer, ownedMap, percent, PlayerSearch, ShareButton, Skeleton, Stat, toast, winRate } from "../ui";
import { BattlesTab } from "./player-battles";
import { CardsTab } from "./player-cards";
import { BattleItem, CardWall, count, FormStrip, leagueName, Matchups, playerPath, PlayedDeckRow, score, Section, Spans, versusPath, whole } from "./player-parts";
import { ComparePanel, RivalCards, RivalsTab } from "./player-rivals";

const TABS = [["", "Overview"], ["decks", "Decks"], ["rivals", "Rivals"], ["battles", "Battles"], ["cards", "Cards"]] as const;

export default function PlayerPage({ tag: raw = "", tab = "" }: { tag?: string; tab?: string }) {
  const tag = cleanTag(raw); const me = useMe(); const recent = useRecentPlayers();
  const { data, error, refreshing, retry } = useApi<PlayerData>(tag ? `/api/players/${tagPath(tag)}` : null);
  const isMe = Boolean(tag && me?.tag === tag); const name = data?.player.name;
  const known = TABS.some(([key]) => key === tab);
  useEffect(() => {
    if (!data) return;
    const player = { tag: data.player.tag, name: data.player.name };
    rememberPlayer(player);
    // Names change in the game; the header follows.
    if (readMe()?.tag === player.tag && readMe()?.name !== player.name) setMe(player);
  }, [data]);
  useEffect(() => {
    if (!name) return;
    const timer = setTimeout(() => { document.title = `${name} · Draft Royale`; });
    return () => clearTimeout(timer);
  }, [name, tab]);
  useEffect(() => { if (tab === "decks" && isMe) navigate("/decks", { replace: true }); }, [tab, isMe]);

  if (!tag || error) return <main className="page"><div className="pl-lost">
    {error && error.status !== 404 && error.status !== 400 ? <Failure error={error} retry={retry} /> : <Empty title={error?.message ?? "That is not a player tag"}><PlayerSearch onPick={openPlayer} autoFocus /></Empty>}
  </div></main>;
  if (!data) {
    const hit = seenPlayer(tag); const guess = (isMe ? me : recent.find((player) => player.tag === tag))?.name ?? hit?.name ?? tag;
    return <main className="page" aria-busy="true"><header className="panel pl-head"><div className="pl-id"><div><h1 className="h1 pl-name">{guess}</h1><p className="dim pl-sub" role="status">{guess !== tag && <span className="faint">{tag}</span>}{hit?.clan && <span className="truncate">{hit.clan}</span>}<span className="spin" aria-label="Loading" /></p></div>{hit?.trophies ? <div className="pl-facts"><Stat value={whole(hit.trophies)} label="Trophies" /></div> : null}</div></header><Skeleton height={150} /><Skeleton height={190} count={2} /></main>;
  }
  return <main className="page">
    <Head data={data} isMe={isMe} me={me} showDeck={known && tab !== ""} refreshing={refreshing} refresh={() => { retry(); toast("Updating"); }} />
    <nav className="pl-tabs" aria-label="Player">{TABS.map(([key, label]) => <Link key={key} to={key === "decks" && isMe ? "/decks" : playerPath(tag, key)} aria-current={(known ? tab : "") === key ? "page" : undefined}>{label}</Link>)}</nav>
    {tab === "decks" ? <DecksTab data={data} /> : tab === "rivals" ? <RivalsTab tag={tag} compareTitle={isMe ? "Compare with a friend" : `Compare with ${data.player.name}`} />
      : tab === "battles" ? <BattlesTab tag={tag} modes={data.byMode} total={data.overall.games} /> : tab === "cards" ? (data.player.cards.length ? <CardsTab cards={data.player.cards} /> : refreshing ? <Skeleton height={150} count={3} /> : <Empty title="No cards on record" />) : <Overview data={data} isMe={isMe} refreshing={refreshing} />}
  </main>;
}

function Head({ data: { player, stale }, isMe, me, refresh, refreshing, showDeck }: { refreshing: boolean; /** The overview shows the deck itself, with what to change in it. */ showDeck: boolean; data: PlayerData; isMe: boolean; me: { tag: string; name: string } | null; refresh: () => void }) {
  const owned = useMemo(() => ownedMap(player.cards), [player.cards]);
  const ranked = player.ranked;
  return <header className="panel pl-head">
    <div className="pl-id">
      <div><h1 className="h1 pl-name">{player.name}</h1><p className="dim pl-sub"><span className="faint">{player.tag}</span>{player.clan && <span className="truncate">{player.clan}</span>}{stale && !refreshing && Date.parse(player.fetchedAt) > 0 && Date.now() - Date.parse(player.fetchedAt) > 120_000 && <span className="faint pl-old">Updated {ago(player.fetchedAt)}</span>}</p></div>
      <div className="pl-facts">
        {(player.trophies > 0 || !stale) && <Stat value={whole(player.trophies)} label="Trophies" />}
        {ranked && <Stat value={ranked.trophies ? whole(ranked.trophies) : leagueName(ranked.league)} label={ranked.trophies ? leagueName(ranked.league) : "Ranked"} />}
        {ranked?.rank ? <Stat value={`#${whole(ranked.rank)}`} label="World rank" /> : player.kingLevel > 0 && <Stat value={player.kingLevel} label="King level" />}
      </div>
    </div>
    <div className="pl-now">
      {showDeck && player.currentDeck.length > 0 && <DeckCards cards={player.currentDeck} owned={owned} />}
      <div className="row wrap pl-actions">
        {!isMe && me && <Link className="btn gold" to={versusPath(me.tag, player.tag)}><Swords size={17} />Head to head</Link>}
        {!isMe && <button className={`btn${me ? "" : " gold"}`} onClick={() => { setMe({ tag: player.tag, name: player.name }); toast(`Hi, ${player.name}`); }}><UserCheck size={17} />This is me</button>}
        <ShareButton path={playerPath(player.tag)} image={`/og/p/${tagPath(player.tag)}.png`} title={player.name} />
        <button className="btn icon" onClick={refresh} disabled={refreshing} aria-busy={refreshing} aria-label={refreshing ? "Updating" : "Refresh"} title={refreshing ? "Updating" : "Refresh"}>{refreshing ? <span className="spin" /> : <RefreshCw size={17} />}</button>
      </div>
    </div>
  </header>;
}

function More({ to, children }: { to: string; children: string }) { return <Link className="pl-more" to={to}>{children}<ChevronRight size={16} /></Link>; }

function Overview({ data, isMe, refreshing }: { data: PlayerData; isMe: boolean; refreshing: boolean }) {
  const { player, overall, rivals, nemeses, victims, recent } = data; const { tag, name } = player;
  const catalog = useCards(); const owned = useMemo(() => ownedMap(player.cards), [player.cards]);
  const openBattle = (battle: BattleRow) => navigate(`${playerPath(tag, "battles")}?battle=${encodeURIComponent(battle.id)}`);
  const matchups = useMemo(() => {
    const byName = new Map([...catalog.values()].map((card) => [card.name, card.id]));
    const rows = data.archetypes.filter((row) => row.tally.games >= 3).slice(0, 8).map((row) => ({ ...row, card: byName.get(row.archetype) ?? null }));
    return rows.sort((a, b) => winRate(b.tally) - winRate(a.tally) || b.tally.games - a.tally.games);
  }, [data.archetypes, catalog]);
  const best = data.bestDecks.length > 0 && <Section title={isMe ? "Best decks for you" : `Best decks for ${name}`} aside={<More to={isMe ? "/decks" : playerPath(tag, "decks")}>All decks</More>}>
    <div className="pl-fits">{data.bestDecks.map((deck) => <DeckTile key={deck.key} deck={deck} owned={owned} target={targetLevel(player.cards)} />)}</div>
  </Section>;
  const chart = <Section title="Matchups"><div className="panel"><Matchups rows={matchups} /></div></Section>;
  const played = <Section title={isMe ? "Your decks" : "Decks played"} aside={data.decks.length > 4 && !isMe ? <More to={playerPath(tag, "decks")}>All decks</More> : undefined}>
    <div className="pl-played-grid">{data.decks.slice(0, 4).map((entry) => <PlayedDeckRow key={entry.deck.key} played={entry} owned={owned} />)}</div>
  </Section>;
  const check = player.currentDeck.length === 8 && <DeckFixes cards={player.currentDeck} title={isMe ? "Your deck" : "Current deck"} tag={tag} owned={owned} target={targetLevel(player.cards)} played={data.decks.find(({ deck }) => deck.key === siteDeckKey(player.currentDeck))?.tally} showDeck />;
  if (!overall.games) return <>{refreshing ? <Skeleton height={190} /> : <Empty title="No recent battles" />}{check}<ComparePanel tag={tag} title={isMe ? "Compare with a friend" : `Compare with ${name}`} />{best}</>;
  const modes = data.byMode.slice(0, 5);
  return <>
    <section className="panel pl-summary">
      <div className="pl-big"><b>{percent(winRate(overall))}</b><span>{count(overall.wins, "win")}, {count(overall.losses, "loss", "losses")}</span><Spans all={overall} since={data.since} archive={data.archive} /></div>
      <FormStrip battles={recent} onOpen={openBattle} />
      {modes.length > 1 && <div className="pl-modes">{modes.map(({ mode, tally }) => <div key={mode} title={`${mode}: ${percent(winRate(tally))} of ${tally.games}`}>
        <span className="truncate">{mode}</span><span className="pl-share" role="img" aria-label={`${percent(winRate(tally))} win rate`}><i style={{ width: percent(winRate(tally)) }} /></span><b>{score(tally)}</b>
      </div>)}</div>}
    </section>
    {check}

    {rivals.length > 0 ? <Section title="Rivals" aside={<More to={playerPath(tag, "rivals")}>All rivals</More>}><RivalCards tag={tag} rivals={rivals.slice(0, rivals[0]!.tally.games >= 5 ? 5 : 3)} /></Section>
      : <ComparePanel tag={tag} title={isMe ? "Compare with a friend" : `Compare with ${name}`} big />}

    {(nemeses.length > 0 || victims.length > 0) && <div className="pl-cards-split">
      {nemeses.length > 0 && <section className="panel pl-owns bad"><h2 className="h2">Cards that own {isMe ? "you" : name}</h2><CardWall records={nemeses} /></section>}
      {victims.length > 0 && <section className="panel pl-owns good"><h2 className="h2">{isMe ? "Cards you beat" : `Cards ${name} beats`}</h2><CardWall records={victims} /></section>}
    </div>}

    {matchups.length >= 3 && data.decks.length > 1 ? <div className="pl-duo">{chart}{played}</div> : <>{matchups.length >= 3 && chart}{data.decks.length > 0 && played}</>}
    {best}
    {recent.length > 0 && <Section title="Recent battles" aside={<More to={playerPath(tag, "battles")}>All battles</More>}>
      <div className="stack" style={{ gap: 6 }}>{recent.slice(0, 5).map((battle) => <BattleItem key={battle.id} battle={battle} open={false} onToggle={() => openBattle(battle)} />)}</div>
    </Section>}
  </>;
}

function DecksTab({ data }: { data: PlayerData }) {
  const { player } = data; const owned = useMemo(() => ownedMap(player.cards), [player.cards]);
  const { data: fits, error, retry } = useApi<PlayerDecks>(`/api/players/${tagPath(player.tag)}/decks`);
  return <>
    {data.decks.length > 0 && <Section title="Played"><div className="pl-played-grid">{data.decks.slice(0, 8).map((played) => <PlayedDeckRow key={played.deck.key} played={played} owned={owned} />)}</div></Section>}
    <Section title={`Best decks for ${player.name}`}>
      {error ? <Failure error={error} retry={retry} /> : !fits ? <Skeleton height={190} count={3} /> : fits.decks.length ? <div className="pl-fits">{fits.decks.slice(0, 18).map((deck) => <DeckTile key={deck.key} deck={deck} owned={owned} target={fits.target} />)}</div> : <Empty title="No decks yet"><Link className="btn" to="/decks">Browse decks</Link></Empty>}
    </Section>
  </>;
}
