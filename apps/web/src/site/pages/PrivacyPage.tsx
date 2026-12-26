import { Link } from "../router";

const ISSUES = "https://github.com/riddlejack/Draft-Royale/issues/new?title=Player%20page%20removal";

export default function PrivacyPage() {
  return <main className="page" style={{ maxWidth: 720 }}>
    <h1 className="h1">Privacy</h1>
    <section className="panel stack"><h2 className="h2">Player pages</h2>
      <p>Names, tags, clans, cards and battles come from Clash Royale’s public API and a public Kaggle dataset. The site keeps the battles it reads, so history builds up. Anyone can look up any tag.</p></section>
    <section className="panel stack"><h2 className="h2">Without an account</h2>
      <p>Saved decks, recent players and settings stay in this browser. One cookie remembers the player you picked. Draft rooms hold both players’ names and picks; they are normally deleted after 30 days, and finished results after a year. Adding a friend without signing in stores your name and friend list.</p></section>
    <section className="panel stack"><h2 className="h2">With an account</h2>
      <p>The site stores your name, player tag, cards, decks and friends. Passwords are stored only as salted hashes. Signing in with Google also stores the name, verified email and account ID Google sends.</p>
      <p>Friends see when you are online or drafting, when you were last here, and the decks you publish.</p></section>
    <section className="panel stack"><h2 className="h2">Other services</h2>
      <p>Traffic passes through Cloudflare. Player lookups go to Clash Royale through RoyaleAPI’s proxy. Google’s script loads only where Google sign-in is offered. The app has no ads or analytics, and uses IP addresses only to limit abuse, without storing them.</p></section>
    <section className="panel stack"><h2 className="h2">Deleting things</h2>
      <p><b>Your account:</b> <Link to="/me" style={{ textDecoration: "underline" }}>Me</Link>, then Delete account. That erases your sign-in, friends and synced decks. Battles from the public API stay.</p>
      <p><b>Your player page:</b> <a href={ISSUES} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>open an issue on GitHub</a> with your tag. Issues are public. The page and its search result come down; your name still shows in other players’ battles.</p></section>
  </main>;
}
