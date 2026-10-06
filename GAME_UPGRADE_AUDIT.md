# Game experience audit

Audit date: 2026-10-06. “3D” means a WebGL/Three.js scene, not CSS perspective.

| Game | Current renderer | Dimension | Animation / physics | Sound | Mobile | Upgrade state |
|---|---|---:|---|---|---|---|
| Knockout | Three.js + authoritative simulation | 3D | Continuous velocity, friction, restitution, collisions, settling, edge knockouts | Collision/power/turn/win | Pointer drag | Rebuilt |
| Mancala | Three.js + animation queue | 3D | Sequential lift, arc, drop, capture and score commit | Per-stone/capture/turn/win | Tap/raycast | Rebuilt |
| Minigolf | Three.js + canvas | 3D | Real-time ball motion, obstacles, follow camera | Yes | Pointer/touch | Strong existing implementation |
| 8 Ball Pool | Canvas simulation | 2.5D | Continuous balls, rails, pockets and aiming | Yes | Pointer/touch | Strong existing implementation; WebGL table is optional future art upgrade |
| World Monopoly | DOM board + animated dice/token systems | 2.5D | Dice and stepped movement | Yes | Responsive | Strong existing implementation |
| Ludo | DOM board + 3D dice helper | 2.5D | Pawn movement and dice animation | Yes | Tap | Strong existing implementation |
| Blackjack | Three.js dealer/table + DOM cards | 3D hybrid | Deal/flip/chip sequences | Yes | Tap | Strong existing implementation |
| Darts | Canvas | 2.5D | Real-time aim wobble and throw | Yes | Pointer/touch | Strong existing implementation |
| Hold’em | DOM table/cards | 2.5D | Deal, chips and state transitions | Yes | Responsive | Enhanced by shared runtime |
| Three Card Poker | DOM cards | 2.5D | Card deal/flip | Yes | Responsive | Enhanced by shared runtime |
| Uno | DOM cards | 2.5D | Draw/discard transitions | Yes | Tap | Enhanced by shared runtime |
| Battleship | DOM ocean grid | 2.5D | Placement, shot/explosion feedback | Yes | Tap | Enhanced; full ship placement works |
| Tanks | DOM tactical field | 2.5D | Turn movement/fire feedback | Shared SFX | WASD + touch pad | Enhanced |
| Chess | DOM board | 2.5D | Piece movement transitions | Yes | Tap | Enhanced by shared runtime |
| Checkers | DOM board | 2.5D | Move/capture transitions | Yes | Tap | Enhanced by shared runtime |
| Connect 4 | DOM board | 2.5D | Disc drop | Yes | Tap | Enhanced by shared runtime |
| Yahtzee | DOM + shared 3D dice | 3D hybrid | Physical-style dice sequence | Yes | Tap | Strong existing implementation |
| Block Baron | DOM board | 2.5D | Token/state feedback | Yes | Responsive | Enhanced by shared runtime |
| Shuffleboard | DOM board | 2D | Turn-result presentation | Shared SFX | Tap | Needs continuous puck physics in a later dedicated rewrite |
| Dots and Boxes | DOM board | 2D | Line/box feedback | Shared SFX | Tap | Enhanced by shared runtime; intentionally 2D tabletop game |
| Draw & Guess | Canvas | 2D | Live drawing | Yes | Pointer/touch | Intentionally 2D |
| Trivia | DOM quiz show | 2D | Timers/answer feedback | Yes | Tap | Intentionally UI-led party game |
| Code Words | DOM word grid | 2D | Reveal/state feedback | Yes | Tap | Intentionally 2D tabletop game |
| 20 Questions | DOM conversation game | 2D | Turn/state feedback | Shared SFX | Tap | Intentionally text-led by game rules |

## Shared runtime now available to every game

- `GameAnimationQueue` for deterministic sequential presentation.
- `GameFX.events` for decoupled gameplay events.
- Synthesized SFX with persisted master and SFX volumes.
- Optional persistent procedural background music with its own volume.
- Fullscreen control and `F` shortcut on every game page.
- Global mute shortcut (`M`), hover/click feedback, 3D entrance animation, confetti and reusable results presentation.
- Existing accounts, rooms, matchmaking, game rules, state redaction and leaderboards remain intact.
