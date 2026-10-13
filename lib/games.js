'use strict';
// Server-side facts about each game: display name, icon, and how it can be played competitively.
// ranked: 1v1 ranked queue is allowed. Only games whose result every player's browser can confirm,
// whose starting position is the same for both sides, and that have no paid boosts qualify.
// rounds: games that are naturally short (used by "finish N rounds" challenges).
const LIST = [
  ['world-monopoly', 'World Monopoly', '🌍', { long: true }],
  ['uno', 'Uno', '🟥', {}],
  ['ludo', 'Ludo', '🎲', { long: true }],
  ['blackjack', 'Blackjack', '🃏', { house: true }],
  ['holdem', "Texas Hold'em", '👑', { long: true }],
  ['minigolf', 'Minigolf', '⛳', { long: true }],
  ['three-card', 'Three Card Poker', '♠️', { house: true }],
  ['eight-ball', '8 Ball Pool', '🎱', { ranked: true }],
  ['draw-guess', 'Draw & Guess', '✏️', { party: true }],
  ['darts', 'Darts', '🎯', { ranked: true }],
  ['block-baron', 'Block Baron', '🏙️', { long: true }],
  ['trivia', 'Trivia', '🧠', { party: true }],
  ['codewords', 'Code Words', '🕵️', { party: true, teams: true }],
  ['chess', 'Chess', '♟️', { ranked: true }],
  ['checkers', 'Checkers', '⛀', { ranked: true }],
  ['connect4', 'Connect 4', '🔴', { ranked: true, short: true }],
  ['battleship', 'Battleship', '🚢', { ranked: true }],
  ['yahtzee', 'Yahtzee', '🎲', { ranked: true }],
  ['dots-boxes', 'Dots and Boxes', '🔲', { ranked: true, short: true }],
  ['twenty-questions', '20 Questions', '❓', { party: true }],
  ['knockout', 'Knockout', '💥', { ranked: true, short: true }],
  ['tanks', 'Tanks', '💣', { ranked: true }],
  ['shuffleboard', 'Shuffleboard', '🥌', { short: true }],
  ['mancala', 'Mancala', '🪨', { ranked: true }],
];
const GAMES = LIST.map(([id, name, icon, f]) => ({ id, name, icon, ranked: !!f.ranked, house: !!f.house, long: !!f.long, party: !!f.party, short: !!f.short, teams: !!f.teams }));
const byId = Object.fromEntries(GAMES.map(g => [g.id, g]));
const IDS = GAMES.map(g => g.id);
const RANKED = GAMES.filter(g => g.ranked).map(g => g.id);
const nameOf = id => (byId[id] || {}).name || id;
const iconOf = id => (byId[id] || {}).icon || '🎮';
module.exports = { GAMES, byId, IDS, RANKED, nameOf, iconOf };
