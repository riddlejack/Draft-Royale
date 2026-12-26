import type { ReactNode } from "react";
import { CONTACT } from "../contact";
import { Link } from "../router";

const UPDATED = "December 26, 2026";
const line = { textDecoration: "underline" } as const;
const Mail = () => <a href={`mailto:${CONTACT}`} style={line}>{CONTACT}</a>;
const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="panel stack"><h2 className="h2">{title}</h2>{children}</section>;

export default function PrivacyPage() {
  return <main className="page" style={{ maxWidth: 720 }}>
    <h1 className="h1">Privacy</h1>
    <p className="dim">Last updated {UPDATED}</p>
    <Part title="Who runs this">
      <p>Draft Royale is a free fan site run by Jack Riddle, an individual in the United States. It has no ads or analytics, and your information is not sold. To ask a question, or to see, correct or delete your data, email <Mail />.</p></Part>
    <Part title="Player pages">
      <p>Names, tags, clans, cards and battles come from Clash Royale’s public API and a public Kaggle dataset. The site keeps the battles it reads, so history builds up. Anyone can look up any tag.</p>
      <p>To have your player page taken down, email your tag. The page and its search result come down; your name still shows in other players’ battles.</p></Part>
    <Part title="Without an account">
      <p>Saved decks, recent players and settings stay in this browser. One cookie remembers the player you picked, for up to a year. Draft rooms hold both players’ names and picks; they are normally deleted after 30 days, and finished results after a year.</p>
      <p>If you type a name to play by link, pick a nickname. The other player sees it, and so does anyone with the link to the result.</p>
      <p>Adding a friend without signing in stores your name and friend list until you ask for them to be deleted.</p></Part>
    <Part title="With an account">
      <p>The site stores your name, player tag, cards, decks and friends until you delete the account. Passwords are stored only as salted hashes.</p></Part>
    <Part title="Google sign-in">
      <p>Google sends your name, verified email and account ID. The site keeps the email and account ID, uses them only to sign you in, and deletes them when you delete your account. It does not store your Google name, share any of this, or use it for ads or to train AI.</p></Part>
    <Part title="What friends see">
      <p>Your name here, whether you are online or drafting, when you were last here, and the decks you publish.</p></Part>
    <Part title="Children">
      <p>Accounts and friends are for people 13 and older. The site asks for a month and year of birth first. The date stays in your browser and is not saved. The site keeps only that you are old enough. If you think a child under 13 has an account, email <Mail /> and it will be deleted.</p></Part>
    <Part title="Other services">
      <p>Traffic passes through Cloudflare. Player lookups go to Clash Royale through RoyaleAPI’s proxy. Google’s script loads only where Google sign-in is offered. The app uses IP addresses only to limit abuse, without storing them.</p></Part>
    <Part title="Deleting your account">
      <p>Go to <Link to="/me" style={line}>Me</Link>, then Delete account. That erases your sign-in, friends and synced decks from the site straight away, and from backups within about two weeks. Battles from the public API stay.</p></Part>
    <Part title="Backups and logs">
      <p>The database is backed up every day and before each update. Backups hold everything described here and are deleted after about two weeks. A log of failed connections is also kept for about two weeks. It can include a player tag someone looked up, but not IP addresses or emails.</p></Part>
    <Part title="Your rights">
      <p>Depending on where you live, you may have a right to see, correct, move or delete your data, or to object to its use. Email from anywhere and the request is treated the same way. People in the UK and EU can also complain to their data protection regulator.</p>
      <p>Account data is used to provide what you ask for. Public game data is used to show game history and statistics, which is the site’s legitimate interest.</p>
      <p>The site does not track you across other sites, so it does not respond to Do Not Track.</p></Part>
    <Part title="Changes">
      <p>The date at the top changes when this page does. A notice on the site announces any significant change.</p></Part>
  </main>;
}
