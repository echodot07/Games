# Game Night Arcade

Online multiplayer browser games. Players log in with Discord, one person creates a room, and friends join with a 6-letter room code or an invite link.

| Game | Players |
| --- | --- |
| Ludo | 2–4, bots available |
| Minigolf | 1–4 |
| Blackjack | 1–5 vs dealer |
| Texas Hold'em | 2–8, bots available |
| Three Card Poker | 1–4 vs dealer |
| 8 Ball Pool | 2 |
| Uno | 2–6, bots available |
| Draw & Guess | 2–8 |
| Darts | 1–4 |
| World Monopoly | 2–6, bots available |
| Block Baron | 2–4, bots available |
| Trivia | 1–12, bots available |
| Code Words | 4–12 |
| Chess | 2, bot available |
| Checkers | 2, bot available |
| Connect 4 | 2, bot available |
| Battleship | 2, bot available |
| Yahtzee | 1–6, bots available |
| Dots and Boxes | 2–4, bots available |
| 20 Questions | 2–12, bots available |
| Knockout | 2–8, bots available |
| Tanks | 2–4, bots available |
| Shuffleboard | 1–4, bots available |
| Mancala | 2, bot available |

The home screen also includes Quick Play matchmaking, a list of joinable public rooms, friends and game invites, weekly and all-time leaderboards, player profiles, and unlockable badges. Players can chat and send emoji reactions from game rooms, while spectators can watch games already in progress.

## Setup

You need [Node.js](https://nodejs.org) 18 or newer.

### 1. Create a Discord app

1. Go to <https://discord.com/developers/applications> and click **New Application**.
2. Open **OAuth2**. Copy the **Client ID**, then click **Reset Secret** and copy the **Client Secret**.
3. Under **Redirects**, add `http://localhost:3000/auth/discord/callback` and save. If you host the site somewhere else, add that address too (for example `https://games.example.com/auth/discord/callback`).

### 2. Configure the server

Copy `.env.example` to `.env` and fill it in:

```env
DISCORD_CLIENT_ID=your client id
DISCORD_CLIENT_SECRET=your client secret
BASE_URL=http://localhost:3000
```

`BASE_URL` must be the address people type into their browser, and `BASE_URL/auth/discord/callback` must be listed as a redirect in the Discord app. Never share or commit `.env`.

### 3. Run it

```sh
npm install
npm start
```

Open <http://localhost:3000>.

## Playing with friends

1. Log in with Discord and pick a game.
2. Click **Create room**, or use **Quick play** to join an available public room automatically. A new room gives you a room code and an invite link.
3. Friends log in and either type the code into **Join game** on the main menu, or open the invite link.
4. The room creator (the host, marked 👑) adds bots if they want and clicks **Start game**.

Anyone who joins after the game starts watches as a spectator. The host can press **Back to lobby** to end the game and start another.

### Letting friends outside your network connect

`localhost` only works on your own computer. For friends elsewhere, the server needs a public address:

- **Host it:** deploy the folder to a Node host such as Render, Railway or Fly.io, set the three `.env` values as environment variables there, and set `BASE_URL` to the site's `https://` address.
- **Tunnel it:** run a tunnel such as `cloudflared tunnel --url http://localhost:3000` and set `BASE_URL` to the tunnel address.

Whichever you choose, add `BASE_URL/auth/discord/callback` to the Discord app's redirects.

## How it works

- `server.js` handles Discord login (OAuth2 with the `identify` scope only), rooms and room codes, and relays messages over WebSockets.
- The host's browser runs the game rules. Other players send their moves to the host, and the host sends the updated game back to everyone. Private information, such as other players' Uno hands, the Draw & Guess word and the dealer's hidden card, is only sent to the players allowed to see it.
- If the host disconnects for more than 8 seconds, another connected player automatically becomes host and the game continues from the last saved state. Players who refresh or reconnect get their seat back.
- Rooms with nobody connected are deleted after 30 minutes.

Known limits:

- The host's browser has the full game state, so a host who opens the developer tools could see hidden cards.
- If a player disconnects on their turn, the game waits for them to come back.

## Local testing without Discord

Set `DEV_LOGIN=1` in `.env` to show a **Test login** box that accepts any name. This skips Discord entirely, so only use it on your own machine and turn it off before sharing the site.

## Files

- `server.js`: login, rooms and the WebSocket relay
- `public/index.html`: login page and main menu
- `public/games/net.js`: shared online lobby and sync code used by every game
- `public/games/common.css`, `public/games/common.js`: shared styles and helpers
- `public/games/*.html`: one page per game
