import type { CSSProperties } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import type { ArenaSettings, DeckShelf, SiteCard, SiteHome } from "@draft-royale/shared";
import { DEFAULT_ARENA_SETTINGS } from "@draft-royale/shared";
import { storage } from "../../arena/client";
import { BACK, formatOf, withMode, type DraftMode } from "../../arena/components/rules";
import { useApi } from "../api";
import { cardArt, smallArt, tinyArt, useCards } from "../cards";
import { seenPlayer, useMe, useRecentPlayers, type Me } from "../me";
import { findPlayer, useMine, type Mine } from "../mine";
import { Link, navigate, tagPath } from "../router";
import { ago, compact, DeckCards, DeckNumbers, Failure, FitTag, OpenInGame, openPlayer, PlayerSearch, Skeleton } from "../ui";
import "./home.css";

const FACES = ["princess-ev1", "hog-rider", "pekka-ev1", "knight-hero", "baby-dragon-ev1", "mega-knight-ev1", "archer-queen", "goblin-barrel-ev1"].map(smallArt);
/** Two hands of four, facing each other. On phones the same eight close into one arc. */
const SEATS: [x: number, y: number, turn: number, phoneX: number, phoneY: number, phoneTurn: number][] = [
  [-548, 52, -26, -196, 46, -27], [-470, -62, -14, -144, 20, -19], [-392, 74, -5, -88, 4, -11], [-318, -30, 7, -30, -4, -4],
  [318, -30, -7, 30, -4, 4], [392, 74, 5, 88, 4, 11], [470, -62, 14, 144, 20, 19], [548, 52, 26, 196, 46, 27],
];
function Hands({ faces }: { faces: readonly string[] }) {
  return <div className="hands" aria-hidden="true">{SEATS.map(([x, y, turn, px, py, pt], index) => faces[index] && <span key={`${index}${faces[index]}`} style={{ "--x": `${x}px`, "--y": `${y}px`, "--t": `${turn}deg`, "--px": `${px}px`, "--py": `${py}px`, "--pt": `${pt}deg`, "--i": index } as CSSProperties}><img src={faces[index]} alt="" draggable={false} fetchPriority="high" /></span>)}</div>;
}

/** Someone picked from the results is on record, so their page opens at once. A typed tag is checked first, and a wrong one is said here. */
const lookUp = (player: { tag: string }) => seenPlayer(player.tag) ? openPlayer(player) : findPlayer(player).then(openPlayer);

function Welcome() {
  const recent = useRecentPlayers();
  return <section className="welcome">
    <Hands faces={FACES} />
    <div className="welcome-in">
      <h1>Your decks.<br /><b>Your rivals.</b></h1>
      <PlayerSearch onPick={lookUp} placeholder="#TAG or name" />
      {recent.length > 0 && <Recent players={recent} />}
    </div>
  </section>;
}
function Recent({ players }: { players: readonly Me[] }) { return <div className="recent">{players.slice(0, 3).map((player) => <Link key={player.tag} className="chip" to={`/p/${tagPath(player.tag)}`}>{player.name}</Link>)}</div>; }

function Returning({ me, mine, loading }: { me: Me; mine: Mine | null; loading: boolean }) {
  const cards = useCards(); const recent = useRecentPlayers().filter((player) => player.tag !== me.tag); const to = `/p/${tagPath(me.tag)}`;
  const deck = mine?.player.currentDeck ?? [];
  const faces = deck.length === 8 && cards.size ? deck.map((card, index) => cards.has(card.id) ? cardArt(cards.get(card.id), card.form) : FACES[index]!) : loading || !cards.size ? [] : FACES;
  return <section className="welcome back">
    <Hands faces={faces} />
    <div className="welcome-in">
      <Link to={to} className="welcome-name"><h1><b>{me.name}</b></h1><p>{mine ? <>{mine.player.trophies.toLocaleString("en")} trophies{mine.player.clan && ` · ${mine.player.clan}`}</> : me.tag}</p></Link>
      <div className="welcome-go"><Link className="btn gold big" to={to}>My profile</Link><Link className="btn big" to="/decks/for-you">Decks for me</Link></div>
      <PlayerSearch onPick={lookUp} placeholder="Look up #TAG or name" quiet />
      {recent.length > 0 && <Recent players={recent} />}
    </div>
  </section>;
}

const MODES = (["mega", "blind", "triple", "classic", "sabotage"] as const).map(formatOf);
/** The draft page opens on the last mode used, so a tile sets it on the way there. */
function openMode(mode: DraftMode) {
  storage.set("settings", withMode({ ...DEFAULT_ARENA_SETTINGS, ...storage.get<Partial<ArenaSettings>>("settings", {}) }, mode));
}
const Fan = ({ faces }: { faces: readonly string[] }) => <span className="fan" aria-hidden="true">{faces.map((key, index) => { const style = { "--n": index - (faces.length - 1) / 2 } as CSSProperties; return key !== BACK ? <img key={index} src={tinyArt(key)} alt="" loading="lazy" style={style} /> : <i key={index} className="face-down" style={style} />; })}</span>;
function DraftTile() {
  return <section className="play" aria-labelledby="draft-title">
    <h2 id="draft-title">Draft a friend</h2>
    <div className="play-modes">
      {MODES.map(({ key, title, cards }) => <Link key={key} to="/draft" className={`play-mode is-${key}`} onClick={() => openMode(key)}><Fan faces={cards} /><span>{title}</span></Link>)}
    </div>
  </section>;
}

const REELS = [["hog-rider", "miner", "balloon", "golem", "x-bow"], ["the-log", "fireball", "arrows", "poison", "rocket"], ["musketeer", "electro-wizard", "wizard", "witch", "princess"]];
function RouletteTile() {
  return <Link to="/roulette" className="spin-tile">
    <span className="reels" aria-hidden="true">{REELS.map((keys, index) => <span key={index} className="reel"><span style={{ "--i": index } as CSSProperties}>{[keys.at(-1)!, ...keys, keys[0]!, keys[1]!].map((key, at) => <img key={at} src={tinyArt(key)} alt="" loading="lazy" />)}</span></span>)}</span>
    <span className="spin-label">Roulette<ArrowRight size={22} /></span>
  </Link>;
}

function LiveTile({ shelf, mine }: { shelf: DeckShelf; mine: Mine | null }) {
  const deck = shelf.preview[0];
  if (!deck) return null;
  return <article className="live-tile">
    <Link to={`/decks/${shelf.key}`} className="live-head"><span className="live-dot" /><strong className="truncate">{shelf.label}</strong><span className="faint small">{shelf.count} {shelf.count === 1 ? "deck" : "decks"}</span><ChevronRight size={18} className="faint" /></Link>
    <Link to={`/deck/${deck.key}`} className="live-deck"><DeckCards cards={deck.cards} owned={mine?.owned} target={shelf.levelsMatter ? mine?.target : undefined} four /><strong className="truncate">{deck.name}</strong></Link>
    <div className="row spread"><DeckNumbers deck={deck} /><OpenInGame deck={deck} small /></div>
  </article>;
}
function RankedRows({ shelf, mine }: { shelf: DeckShelf; mine: Mine | null }) {
  return <ol className="ranks">{shelf.preview.map((deck, index) => <li key={deck.key}>
    <span className="rank">{index + 1}</span>
    <Link to={`/deck/${deck.key}`} className="rank-deck"><span className="row"><strong className="truncate">{deck.name}</strong>{mine && <FitTag deck={mine.fit(deck, shelf.levelsMatter)} />}</span><DeckCards cards={deck.cards as SiteCard[]} owned={mine?.owned} target={mine?.target} wrap /><DeckNumbers deck={deck} /></Link>
    <OpenInGame deck={deck} small />
  </li>)}</ol>;
}
function Heading({ title, to, more, live = false }: { title: string; to: string; more: string; live?: boolean }) { return <div className="row spread"><h2 className="h2 row">{live && <span className="live-dot" />}{title}</h2><Link to={to} className="more">{more}<ChevronRight size={17} /></Link></div>; }

export default function HomePage() {
  const me = useMe(); const { mine, loading } = useMine(); const { data, error, retry } = useApi<SiteHome>("/api/site/home");
  const events = data?.shelves.filter((shelf) => shelf.live && shelf.kind !== "meta" && shelf.preview.length) ?? [];
  const ranked = data?.shelves.find((shelf) => shelf.key === "ranked" && shelf.preview.length);
  const classics = data?.shelves.find((shelf) => shelf.key === "classics" && shelf.preview.length);
  return <main className="page home">
    {me ? <Returning key={me.tag} me={me} mine={mine} loading={loading} /> : <Welcome />}
    {data && <p className="trust">{compact(data.battles)} battles<i />{compact(data.players)} players{data.updatedAt && <><i />updated {ago(data.updatedAt)}</>}</p>}
    <div className="play-row"><DraftTile /><RouletteTile /></div>
    {error ? <Failure error={error} retry={retry} /> : !data ? <Skeleton height={260} count={2} /> : <>
      {events.length > 0 && <section className="stack"><Heading title="Live now" to={`/decks/${events[0]!.key}`} more="All events" live /><div className="live-row">{events.map((shelf) => <LiveTile key={shelf.key} shelf={shelf} mine={mine} />)}</div></section>}
      {ranked && <section className="stack"><Heading title="Top in Ranked" to="/decks/ranked" more={`All ${ranked.count}`} /><RankedRows shelf={ranked} mine={mine} /></section>}
      {classics && <section className="stack"><Heading title="Famous decks" to="/decks/classics" more={`All ${classics.count}`} /><div className="classic-row">{classics.preview.map((deck) => <button key={deck.key} className="classic" onClick={() => navigate(`/deck/${deck.key}`)}><DeckCards cards={deck.cards} four /><span className="row spread"><strong className="truncate">{deck.name}</strong>{mine && <FitTag deck={mine.fit(deck)} />}</span></button>)}</div></section>}
    </>}
  </main>;
}
