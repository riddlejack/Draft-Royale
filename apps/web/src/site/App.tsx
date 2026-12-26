import { Suspense, useEffect, useLayoutEffect, type ReactNode } from "react";
import { Home as HomeIcon, Layers, Swords, UserRound } from "lucide-react";
import { freezeClock } from "./boot";
import { CatalogProvider } from "./cards";
import { FriendsButton, FriendsHost } from "./friends/Friends";
import { useMe } from "./me";
import { Link, tagPath, usePath } from "./router";
import { findRoute, pageOf } from "./routes";
import { Skeleton, Toaster } from "./ui";
import "@fontsource-variable/nunito-sans/index.css";
import "./site.css";

/** Marks the moment the page itself is in place, which is when the clock may run again. */
function Shown({ children }: { children: ReactNode }) { useLayoutEffect(() => { freezeClock(null); performance.mark("live"); }, []); return children; }

export function App() {
  const path = usePath(); const me = useMe();
  const found = findRoute(path);
  const mine = me ? `/p/${tagPath(me.tag)}` : "/me";
  useEffect(() => { document.title = found && path !== "/" ? `${found.title} · Draft Royale` : "Draft Royale"; }, [found?.title, path]);
  const tabs = [
    { to: "/", label: "Home", icon: HomeIcon, on: path === "/" },
    { to: "/decks", label: "Decks", icon: Layers, on: /^\/(deck|build|roulette|saved)/.test(path) },
    { to: "/draft", label: "Draft", icon: Swords, on: /^\/(draft|mirror)/.test(path) },
    { to: mine, label: "Me", icon: UserRound, on: path === "/me" || (me !== null && path.startsWith(mine)) },
  ];
  const Component = found && pageOf(found);
  return <CatalogProvider><div className="site">
    <header className="topbar"><div className="topbar-in">
      <Link to="/" className="brand" aria-label="Draft Royale home">Draft<b>Royale</b></Link>
      <nav className="nav" aria-label="Main">{tabs.map(({ to, label, icon: Icon, on }) => <Link key={label} to={to} aria-current={on ? "page" : undefined}><Icon size={18} />{label}</Link>)}</nav>
      <FriendsButton />
      <Link to="/me" className="me-chip"><UserRound size={16} /><span className="truncate">{me ? me.name : "Add player"}</span></Link>
    </div></header>
    <Suspense fallback={<main className="page"><Skeleton height={180} count={5} /></main>}>
      {Component ? <Shown><Component key={found.title === "Decks" || found.title === "Player" ? found.title : path} {...found.params} /></Shown> : <main className="page"><div className="panel empty"><h1 className="h1">Page not found</h1><Link className="btn gold" to="/">Home</Link></div></main>}
    </Suspense>
    <footer className="foot">This material is unofficial and is not endorsed by Supercell. For more information see <a href="https://supercell.com/en/fan-content-policy/" target="_blank" rel="noreferrer">Supercell’s Fan Content Policy</a>.<br />Older battles: <a href="https://www.kaggle.com/datasets/jackmangione/clash-royale-matchups-june2026" target="_blank" rel="noreferrer">Jack Mangione, Kaggle, CC BY-NC-SA 4.0</a><br /><Link to="/privacy">Privacy</Link></footer>
    <FriendsHost />
    <Toaster />
  </div></CatalogProvider>;
}
