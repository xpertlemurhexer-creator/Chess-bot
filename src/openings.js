// A small personal repertoire per style, so bots open like people with favourite lines.
import { Chess } from 'chess.js';

const L = (name, moves) => ({ name, moves: moves.split(' ') });

const BOOK = {
  aggressive: [
    L('Italian Game', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+'),
    L('Vienna Gambit', 'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3'),
    L('Grand Prix Attack', 'e4 c5 Nc3 Nc6 f4 g6 Nf3 Bg7 Bc4'),
    L('Sicilian Najdorf', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6'),
    L("King's Indian Defence", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5'),
    L('Sicilian vs 1.e4 alternatives', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6'),
    L('Dutch Defence', 'd4 f5 c4 Nf6 g3 e6 Bg2 Be7'),
  ],
  positional: [
    L("Queen's Gambit Declined", 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6'),
    L('English Opening', 'c4 e5 Nc3 Nf6 g3 d5 cxd5 Nxd5 Bg2 Nb6'),
    L('Catalan', 'd4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O'),
    L('Ruy Lopez', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6'),
    L('French Defence', 'e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7'),
    L('Nimzo-Indian', 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5'),
  ],
  defensive: [
    L('London System', 'd4 d5 Bf4 Nf6 e3 e6 Nf3 c5 c3 Nc6 Nbd2 Bd6 Bg3'),
    L('Caro-Kann', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6'),
    L('Slav Defence', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5'),
    L('Petrov Defence', 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5'),
    L('Caro-Kann vs others', 'e4 c6 Nf3 d5 Nc3 Bg4'),
    L('Colle System', 'd4 Nf6 Nf3 e6 e3 d5 Bd3 c5 c3'),
  ],
  tactical: [
    L('Italian: Two Knights', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5'),
    L('Scotch Game', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5'),
    L('Scandinavian', 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6'),
    L('Albin Countergambit', 'd4 d5 c4 e5 dxe5 d4 Nf3 Nc6'),
    L('Benko Gambit', 'd4 Nf6 c4 c5 d5 b5 cxb5 a6'),
  ],
  romantic: [
    L("King's Gambit", 'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5'),
    L('Evans Gambit', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4'),
    L('Danish Gambit', 'e4 e5 d4 exd4 c3 dxc3 Bc4 cxb2 Bxb2'),
    L('Smith-Morra Gambit', 'e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6 Nf3'),
    L('Budapest Gambit', 'd4 Nf6 c4 e5 dxe5 Ng4 Bf4 Nc6 Nf3 Bb4+'),
  ],
};
BOOK.balanced = [...BOOK.positional.slice(0, 3), ...BOOK.aggressive.slice(0, 3), ...BOOK.defensive.slice(0, 3), ...BOOK.tactical.slice(0, 2)];

/**
 * Returns { san, name } if the bot's repertoire has a move for this history, else null.
 * history: SAN moves played so far.
 */
export function bookMove(styleKey, history, maxPlies, preferName) {
  if (history.length >= maxPlies) return null;
  const lines = BOOK[styleKey] || BOOK.balanced;
  const options = [];
  for (const line of lines) {
    if (line.moves.length <= history.length) continue;
    if (history.every((m, i) => line.moves[i] === m)) options.push({ san: line.moves[history.length], name: line.name });
  }
  if (!options.length) return null;
  const same = options.filter((o) => o.name === preferName);
  const pool = same.length ? same : options;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  // verify legality
  const c = new Chess();
  try { for (const m of history) c.move(m); c.move(pick.san); } catch { return null; }
  return pick;
}

export function bookKeyForStyle(style) {
  return BOOK[style] ? style : 'balanced';
}
