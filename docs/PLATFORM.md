# Game Night Arcade platform

How progression, competitive play, the economy and the community features work, for whoever maintains the server.

## Architecture

- `server.js` owns logins, friends, rooms and the game relay. It hands its context to `lib/platform.js` and calls the platform hooks at each point where the services need to act: a result, a confirmation, a game start, chat, joining a room, leaving, Stripe events and socket messages.
- Each service is a pure module in `lib/` with its own unit tests:

| Module | Service |
|---|---|
| `progression.js` | Daily challenges, weekly missions, the login calendar and streaks, 135 achievements, mastery levels 1–100 for each game |
| `rating.js` | Glicko-2, divisions Bronze III to Champion, decay for inactive players, season reset |
| `matchmaking.js` | Ranked queue whose skill window widens over time; avoids instant rematches |
| `season.js` | 30-day seasons with 50 levels, free and premium tracks, themed cosmetics |
| `shop.js` | Daily deals and the weekly bundle (decided by date, so the same for every player), gifting rules |
| `wallet.js` | Coins, catalog, cosmetics, boosts, idempotent purchases, refunds and debt |
| `clans.js`, `parties.js` | Clans (roles, XP, wars), parties of 2–8 |
| `moderation.js` | Blocks, mutes, reports, chat filter, sanctions, privacy |
| `tournaments.js` | Single and double elimination, round robin, Swiss |
| `admin.js`, `analytics.js` | Config and feature flags with an audit log; hashed, de-duplicated metrics |
| `store.js` | Atomic JSON files, an append-only ledger, daily backups |

## Data

There is no database. Data lives in JSON files in `DATA_DIR`, which defaults to the app folder. All of them are in `.gitignore`.

| File | Contents |
|---|---|
| `.wallet.json` | Coins, owned cosmetics, boosts, payments, purchase history (existing file, kept as is) |
| `.stats.json` | Careers, XP, weekly and monthly win tallies (existing file) |
| `.friends.json`, `.sessions.json`, `.rooms.json` | Existing files |
| `.progress.json` | Challenges, login streaks, achievements, mastery rewards, season progress, Stripe payment index |
| `.ranked.json` | Ratings for each game, match history, archived seasons, matchups per day |
| `.community.json` | Clans, clan wars, parties |
| `.moderation.json` | Reports, flags, sanctions, blocks, mutes, privacy settings |
| `.tournaments.json` | Tournaments |
| `.admin.json` | Config, feature flags, audit log |
| `.analytics.json` | Daily counters, kept for 120 days |
| `.ledger.jsonl` | Every coin change and grant. Append-only, never rewritten. |

How the data is kept safe:

- **No migration step.** New files start empty, and existing files are read unchanged. I tested booting on a copy of the real data: coins, cosmetics and stats came through intact.
- **Owned items are never dropped.** Item ids the code doesn't recognise are kept, not deleted.
- **Atomic writes.** Every write goes to a temp file first and is then renamed into place.
- **Saved before replying.** Any request that changes money or progress writes to disk before it answers. So does every Stripe webhook, so if the server crashes first, Stripe retries.
- **Daily backups** go to `DATA_DIR/backups/YYYY-MM-DD/`, and the last 14 are kept.
- **Graceful shutdown.** On SIGTERM everything is saved, and browsers are told to reconnect (close code 1012).

## Trust model: who decides results

Each game's rules run in the host player's browser, as before. The server can't replay 24 games, so it checks results this way:

1. The host reports the winners, as before. Career stats are recorded straight away.
2. Every other seated player's browser runs the same `result()` check on the state it received, and sends `confirm`.
3. When the reports match, the result is **verified**. If another player's report disagrees, the result is **disputed**: nobody gets anything, it is flagged for admins, and a ranked match is cancelled.
4. If nobody confirms within 20 seconds (for example, everyone else left), casual rewards are still paid. Ranked is rated only if the loser has left.
5. Forfeits in ranked and tournament matches are decided by the server: a player who leaves on purpose, or is gone for 60 seconds, loses.

Anti-farming:

- Wins pay coins only against other people, never against bots.
- After 6 games in one day between the same group of players (configurable), that group stops earning rewards. The pattern is flagged.
- Ranked ratings between the same two players change only 3 times a day.
- Ranked needs 3 finished casual games first.
- Gifting needs an account at least 3 days old with 5 finished games. Gifts go to friends only, cosmetics only, at most 3 a day.
- There is no coin trading and no cash-out.

## Fair play in ranked and tournaments

- Rooms are private, with exactly the two seated players. Anyone else who joins can only watch.
- The match starts by itself once both players are present. There are no bots, game options stay at their defaults, and **boosts are never applied**.
- Spectators receive a 4-second delayed feed. They get the same redacted view as any non-player, so hidden hands, ships, words and keys never reach them. This was checked in a browser for Uno, Hold'em, Battleship, Draw & Guess, 20 Questions and Code Words.

## Ranked games

These games have ranked 1v1 play: 8 Ball, Darts, Chess, Checkers, Connect 4, Battleship, Yahtzee, Dots and Boxes, Knockout, Tanks and Mancala.

They're listed in `lib/games.js`. A game qualifies when every player's browser can confirm its result and both players start in the same position.

## API

All routes need a logged-in session. All POST and DELETE requests are rate limited and checked for a same-site Origin.

| Area | Routes |
|---|---|
| Hub | `GET /api/hub` |
| Challenges | `GET /api/challenges`, `POST /api/challenges/:id/claim`, `POST /api/challenges/bonus/:id/claim` |
| Login rewards | `GET /api/login`, `POST /api/login/claim {tz}` |
| Achievements, mastery | `GET /api/achievements`, `GET /api/mastery` |
| Ranked | `GET /api/ranked/profile`, `POST /api/ranked/queue {game}`, `DELETE /api/ranked/queue` |
| Leaderboards | `GET /api/leaderboards?board=wins\|ranked\|level\|clans&period=week\|month\|all&game&scope=global\|friends&q&page` |
| Season pass | `GET /api/seasons/current`, `GET /api/seasons/progress`, `POST /api/seasons/rewards/:level/claim {track}`, `POST /api/seasons/premium` (coins), `POST /api/seasons/checkout` (Stripe) |
| Shop | `GET /api/shop/daily`, `GET /api/shop/inventory`, `GET /api/shop/history`, `POST /api/shop/purchase {offer,key}`, `POST /api/shop/gift {to,item\|offer,key}` |
| Clans | `GET /api/clans`, `POST /api/clans`, `GET /api/clans/:id`, `POST /api/clans/:id/join`, `POST /api/clans/invite`, `POST /api/clans/requests`, `POST /api/clans/role`, `POST /api/clans/kick`, `POST /api/clans/leave`, `POST /api/clans/edit`, `POST /api/clans/disband`, `GET /api/clans/war` |
| Parties | `GET /api/parties/mine`, `POST /api/parties`, `POST /api/parties/invite`, `POST /api/parties/join`, `POST /api/parties/ready`, `POST /api/parties/game`, `POST /api/parties/open`, `POST /api/parties/launch`, `POST /api/parties/chat`, `POST /api/parties/leave` |
| Tournaments | `GET /api/tournaments`, `POST /api/tournaments`, `GET /api/tournaments/:id` (and `/bracket`, `/spectate`), `POST /api/tournaments/:id/register`, `POST /api/tournaments/:id/checkin`, `POST /api/tournaments/:id/start` |
| Safety | `GET /api/safety`, `POST /api/safety/block`, `POST /api/safety/mute`, `POST /api/safety/report`, `GET` and `POST /api/settings/privacy` |
| Account | `GET /api/account/export`, `POST /api/account/delete {confirm:"DELETE"}` |
| Admin | `/api/admin/*`: overview, config, reports, flags, sanction, ledger, duplicates, payments, coins, audit, analytics, user, tournaments rule and cancel, clans |
| Other | `GET /api/arcade`, `POST /api/telemetry/error`, `GET /healthz` |

## Socket messages

| Direction | Messages |
|---|---|
| Server to client | `reward:earned`, `challenge:progress`, `achievement`, `season:levelup`, `season:premium`, `ranked:updated`, `matchmaking:found`, `matchmaking:status`, `party:invite`, `party:update`, `party:chat`, `party:launch`, `clan:notification`, `tournament:started`, `tournament:match`, `gift`, `victory`, `matchEnd`, `arcade:presence` |
| Client to server | `confirm`, `arcade:join`, `arcade:move`, `arcade:emote`, `arcade:leave` |

Socket protection:

- Sockets need a valid session and a same-site Origin. Suspended accounts are refused.
- Messages other than game state are limited to 8 KB.

## Configuration

**Environment variables** (see `.env.example`): `ADMIN_IDS`, `DATA_DIR`, `APP_ENV`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ANALYTICS_SALT`.

The Stripe webhook needs these events: `checkout.session.completed`, `charge.refunded` and `charge.dispute.created`.

**Feature flags** are set at `/admin.html#config`: challenges, login, achievements, mastery, ranked, season, dailyShop, gifting, clans, clanWars, parties, tournaments, communityTournaments, arcade3d, spectate, analytics and premiumPass.

## Tests

| Command | What it runs |
|---|---|
| `npm test` | 87 tests: unit tests plus integration tests against a real server on a temporary data folder |
| `npm run check` | Syntax check of every script and inline page script |
| CI (`.github/workflows/ci.yml`) | check, test and `npm audit` on every push |

## Known limits

- **Results are decided by the host's browser.** They are not replayed on the server. Agreement between players' browsers stops one cheating host. It can't stop two players who agree to cheat together (win trading). For that, the farming caps and admin flags are the defence.
- **No latency-based matchmaking.** There is one server, so there are no regions.
- **Ranked is 1v1 only.** The rating code supports teams and free-for-all, but no queue uses them yet.
- **Double elimination has a single grand final.** There is no bracket reset if the losers-bracket player wins it.
- **Admins come from `ADMIN_IDS`.** There are no finer-grained admin roles.
- **The arcade's 3D look is fixed:** simple shapes and no custom avatar models. Its frame rate was only measured with software rendering.
