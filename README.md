<div align="center">

# 👑 Draft Royale

**Draft Clash Royale decks against your friends, with Evos, Heroes, and Champions.**

Free, in the browser, no sign-up. Send a friend a link, draft live, and open your deck in the game with one tap.

<a href="https://draft-royale.com"><img alt="Play it at draft-royale.com" src="https://img.shields.io/badge/Play_it-draft--royale.com-ffc93c?style=for-the-badge&labelColor=0e1b2e" height="40"></a>

<img src="docs/images/draft.gif" width="700" alt="Two phones drafting from one board of 36 cards. Each pick appears on both screens at once, and both players ban a card along the way.">

<sub>Both sides of a real Mega draft with bans, sped up.</sub>

</div>

In-game drafts pull from a fixed card pool, exclude Champions and Evolutions, and leave you with no say over the rules. Draft Royale moves the draft to the browser: two players draft live from the full card pool, Evos/Heroes included, then each opens the finished deck in Clash Royale and plays an ordinary friendly battle.

## What you can do

- **Mega, Triple, Quad and Classic Draft.** Then add a twist: Blind, Sabotage (you build their deck), Steal, or Ban.
- **Evos, Heroes, and Champions.** Pick a card's form as you draft it, and the deck fills the game's special slots correctly.
- **Your rules.** Filter the pool by elixir cost, rarity, card type, or family, or include and exclude cards by hand. Set a timer per pick or for the whole draft. Add the Mirror card.
- **Your cards.** Enter your player tag & the drafts will only include cards both players have unlocked.
- **Friends.** See who's online and invite them in one tap. The invite pops up on whatever page they're on. Add a friend with a one-time link, rematch from the same room, or skip accounts and send anyone a room code.
- **Decks.** Popular decks for every current mode, by league and trophy range, ranked by your own card levels if you add your tag. Same-deck battles hand both players the identical deck in the same order.
- **Deck and duel builder.** Filter and sort all the cards, or build four duel decks side by side with no card used twice.
- **Roulette.** A slot machine that deals you a deck.
- **Match records.** Game analytics for any player tag, no sign-up. The server keeps reading public battle logs, so history builds up: head-to-head rivalries, the cards and decks you lose to, tilt after a loss, time of day, trophy timeline.

<div align="center">

<img src="docs/images/screens.webp" width="880" alt="Three screens: choosing a board and a twist, Ultimate Champion decks, and four duel decks side by side">

<sub>Pick a board and a twist · Decks by league · Four duel decks, no card used twice</sub>

<br />

<img src="docs/images/roulette.gif" width="320" alt="The deck roulette spinning like a slot machine and stopping on a full deck">

<sub>Can't decide? Spin for a deck.</sub>

</div>

Draft Royale never touches the game. It builds a deck and hands Clash Royale a deck link; you pick the battle mode in the game yourself.

## Run your own

Requires Node 24+ and pnpm 10+.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @draft-royale/server start
```

Open <http://localhost:4141>. Use `pnpm dev` while developing. It is an Express server, a React front end, a battle collector in `apps/crawler`, and SQLite files under `data/private` (ignored by Git; move the main one with `ARENA_DATABASE_PATH`). `HOST` defaults to `127.0.0.1` and `PORT` to `4141`.

Drafting works with no configuration. Player pages, deck statistics and match records need a free [Clash Royale API](https://developer.clashroyale.com) token. Put settings in `data/private/tracker.env`:

| Setting | What it does |
| --- | --- |
| `CLASH_ROYALE_API_TOKEN` | Enables collection import and battle-log tracking. Used by the server only. |
| `CLASH_ROYALE_API_BASE_URL` | Optional. Defaults to the [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html), which gives the token a fixed IP to allowlist. |
| `GOOGLE_OAUTH_CLIENT_ID` | Optional. Shows Google sign-in. A public Web client ID; no client secret is used. |
| `DRAFT_ROYALE_LEDGER_PATH` | Optional. The battle database the collector writes and the site reads. Deck statistics stay empty until the collector (`node apps/crawler/dist/index.js`) has run for a while. |
| `DRAFT_ROYALE_HIDDEN_TAGS` | Optional. Comma-separated tags of players who asked for their page to be taken down. Their page and search result answer as if the player did not exist. |
| `DRAFT_ROYALE_CLUB_TAGS` | Optional. Comma-separated tags of one friend group, written without `#`. The first account on each tag is befriended with the others. |

Accounts are named after the Clash Royale profile they track, and friends belong to the account, never to the tag, so tracking someone's public tag shows you none of their friends. A public profile does not prove who owns a tag.

Check your changes with `pnpm lint`, `pnpm typecheck`, and `pnpm test`. With the built server running, `pnpm qa:arena` drives a full two-player draft in a headless browser.

## What's not in this repository

No Clash Royale card art, game UI art, or game fonts: every card shows a neutral placeholder, and the live site's artwork files are not redistributed here. The screenshots above show the live site; the art in them belongs to Supercell. The live site's older battles (May and June 2026) are not included either. No player data, deployment configuration, or private project history either.

[MIT license](LICENSE) for the original code. This material is unofficial and is not endorsed by Supercell; see [NOTICE](NOTICE) and Supercell's [Fan Content Policy](https://supercell.com/en/fan-content-policy/).
