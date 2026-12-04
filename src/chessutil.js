// Chess knowledge helpers: everything the bot "knows" as hard facts is computed here,
// so the language model only has to put true facts into words.
import { Chess } from 'chess.js';

export const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
export const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const COLOR_NAME = { w: 'White', b: 'Black' };
const FILES = 'abcdefgh';

export const other = (c) => (c === 'w' ? 'b' : 'w');
export const xy = (s) => [s.charCodeAt(0) - 97, s.charCodeAt(1) - 49];
export const sq = (x, y) => FILES[x] + (y + 1);
export const dist = (a, b) => {
  const [ax, ay] = xy(a), [bx, by] = xy(b);
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
};

export function kingSquare(chess, color) {
  return chess.findPiece({ type: 'k', color })[0];
}

export function zone(square) {
  const [x, y] = xy(square);
  const out = [];
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < 8 && ny >= 0 && ny < 8) out.push(sq(nx, ny));
    }
  return out;
}

export function material(chess) {
  const m = { w: 0, b: 0, wp: 0, bp: 0, pieces: { w: {}, b: {} } };
  for (const row of chess.board())
    for (const p of row) {
      if (!p) continue;
      m[p.color] += VAL[p.type];
      if (p.type === 'p') m[p.color + 'p']++;
      m.pieces[p.color][p.type] = (m.pieces[p.color][p.type] || 0) + 1;
    }
  return m;
}

export function gamePhase(chess) {
  const m = material(chess);
  const nonPawn = m.w + m.b - (m.wp + m.bp) * 100;
  const moveNo = chess.moveNumber();
  if (nonPawn <= 2600) return 'endgame';
  if (moveNo <= 10 && nonPawn >= 5800) return 'opening';
  return 'middlegame';
}

function attackersOf(chess, square, color) {
  try { return chess.attackers(square, color); } catch { return []; }
}

// A piece is "loose/hanging" if the enemy attacks it and it is either undefended
// or attacked by something cheaper than itself.
export function hangingPieces(chess, color) {
  const enemy = other(color);
  const out = [];
  for (const row of chess.board())
    for (const p of row) {
      if (!p || p.color !== color || p.type === 'k') continue;
      const atk = attackersOf(chess, p.square, enemy);
      if (!atk.length) continue;
      const def = attackersOf(chess, p.square, color);
      const cheapest = Math.min(...atk.map((s) => VAL[chess.get(s).type] || 0));
      if (!def.length || cheapest < VAL[p.type]) out.push({ square: p.square, type: p.type, value: VAL[p.type] });
    }
  return out;
}

export function passedPawns(chess, color) {
  const out = [];
  const enemy = other(color);
  const board = chess.board();
  for (const row of board)
    for (const p of row) {
      if (!p || p.type !== 'p' || p.color !== color) continue;
      const [x, y] = xy(p.square);
      let passed = true;
      for (let dx = -1; dx <= 1 && passed; dx++) {
        const fx = x + dx;
        if (fx < 0 || fx > 7) continue;
        for (let ny = 0; ny < 8; ny++) {
          const ahead = color === 'w' ? ny > y : ny < y;
          if (!ahead) continue;
          const q = chess.get(sq(fx, ny));
          if (q && q.type === 'p' && q.color === enemy) { passed = false; break; }
        }
      }
      if (passed) out.push(p.square);
    }
  return out;
}

function pawnFiles(chess, color) {
  const files = new Array(8).fill(0);
  for (const row of chess.board()) for (const p of row) if (p && p.type === 'p' && p.color === color) files[xy(p.square)[0]]++;
  return files;
}

export function pawnWeaknesses(chess, color) {
  const f = pawnFiles(chess, color);
  let doubled = 0, isolated = 0;
  for (let i = 0; i < 8; i++) {
    if (f[i] > 1) doubled += f[i] - 1;
    if (f[i] && !(f[i - 1] || 0) && !(f[i + 1] || 0)) isolated += f[i];
  }
  return { doubled, isolated };
}

export function kingSafety(chess, color) {
  const k = kingSquare(chess, color);
  if (!k) return { square: null, shield: 0, attackers: 0, castled: false, openFiles: 0 };
  const [kx, ky] = xy(k);
  const dir = color === 'w' ? 1 : -1;
  let shield = 0;
  for (let dx = -1; dx <= 1; dx++)
    for (let d = 1; d <= 2; d++) {
      const x = kx + dx, y = ky + dir * d;
      if (x < 0 || x > 7 || y < 0 || y > 7) continue;
      const p = chess.get(sq(x, y));
      if (p && p.type === 'p' && p.color === color) { shield++; break; }
    }
  const enemy = other(color);
  let attackers = 0;
  for (const s of zone(k)) attackers += attackersOf(chess, s, enemy).length;
  const own = pawnFiles(chess, color);
  let openFiles = 0;
  for (let dx = -1; dx <= 1; dx++) if (kx + dx >= 0 && kx + dx < 8 && !own[kx + dx]) openFiles++;
  const homeRank = color === 'w' ? 0 : 7;
  const castled = ky === homeRank && (kx >= 6 || kx <= 2);
  return { square: k, shield, attackers, castled, openFiles, wing: kx >= 5 ? 'kingside' : kx <= 2 ? 'queenside' : 'center' };
}

function zoneAttackCount(chess, kingSq, byColor) {
  let n = 0;
  for (const s of zone(kingSq)) n += attackersOf(chess, s, byColor).length;
  return n;
}

function mobility(chess, color) {
  if (chess.turn() === color) return chess.moves().length;
  const c = new Chess(chess.fen());
  try { c.setTurn(color); return c.moves().length; } catch { return null; }
}

const CENTER = new Set(['d4', 'e4', 'd5', 'e5']);
const EXT_CENTER = new Set(['c3', 'd3', 'e3', 'f3', 'c4', 'f4', 'c5', 'f5', 'c6', 'd6', 'e6', 'f6']);

/**
 * Concrete, verifiable features of a move. Used by the style/plan scoring and
 * handed to the language model as "facts" so it never has to calculate itself.
 */
export function moveFeatures(fen, move) {
  const c = new Chess(fen);
  const us = c.turn(), them = other(us);
  const phase = gamePhase(c);
  const theirKing = kingSquare(c, them), ourKing = kingSquare(c, us);
  const zoneBefore = zoneAttackCount(c, theirKing, us);
  const mobBefore = c.moves().length;
  const ourSafetyBefore = kingSafety(c, us);
  const passedBefore = new Set(passedPawns(c, us));
  const weakBefore = pawnWeaknesses(c, us);
  const enemyHangingBefore = hangingPieces(c, them).reduce((a, h) => a + h.value, 0);
  const ourHangingBefore = new Set(hangingPieces(c, us).map((h) => h.square));

  let m;
  try { m = c.move(move); } catch { return null; }
  const f = { san: m.san, uci: m.from + m.to + (m.promotion || ''), piece: m.piece, from: m.from, to: m.to };
  f.capture = m.captured ? VAL[m.captured] : 0;
  f.captured = m.captured || null;
  f.check = c.inCheck();
  f.mate = c.isCheckmate();
  f.castle = m.flags.includes('k') || m.flags.includes('q');
  f.promotion = !!m.promotion;
  const backRank = us === 'w' ? '1' : '8';
  f.develop = phase !== 'endgame' && (m.piece === 'n' || m.piece === 'b') && m.from[1] === backRank ? 1 : 0;
  f.center = (m.piece === 'p' || m.piece === 'n') ? (CENTER.has(m.to) ? 1 : EXT_CENTER.has(m.to) ? 0.5 : 0) : 0;
  f.kingAttack = zoneAttackCount(c, theirKing, us) - zoneBefore;
  f.towardKing = m.piece === 'k' ? 0 : dist(m.from, theirKing) - dist(m.to, theirKing);
  const [fx, fy] = xy(m.from), [tx, ty] = xy(m.to);
  const forward = us === 'w' ? ty - fy : fy - ty;
  f.retreat = m.piece !== 'p' && m.piece !== 'k' && forward < 0 ? 1 : 0;
  const [kx] = xy(theirKing);
  f.pawnStorm = m.piece === 'p' && Math.abs(tx - kx) <= 2 && phase !== 'endgame' && !m.captured ? 1 : 0;
  const [okx] = xy(ourKing);
  f.weakensKing = m.piece === 'p' && ourSafetyBefore.castled && Math.abs(fx - okx) <= 1 ? 1 : 0;
  f.kingWalk = m.piece === 'k' && !f.castle && phase !== 'endgame' ? 1 : 0;
  // Does the moved piece stand en prise afterwards?
  const hangAfter = hangingPieces(c, us);
  const moved = hangAfter.find((h) => h.square === m.to);
  f.hangs = moved ? moved.value : 0;
  f.sacrifice = moved && moved.value > f.capture + 50 ? moved.value - f.capture : 0;
  f.leavesHanging = hangAfter.filter((h) => h.square !== m.to && !ourHangingBefore.has(h.square)).reduce((a, h) => a + h.value, 0);
  // Trades: capture of an equal-ish piece that can be recaptured
  f.trade = m.captured && m.piece !== 'p' && Math.abs(VAL[m.captured] - VAL[m.piece]) <= 40 && moved ? 1 : 0;
  f.queenTrade = m.captured === 'q' && m.piece === 'q' ? 1 : 0;
  f.passedPush = m.piece === 'p' && passedBefore.has(m.from) ? 1 : 0;
  const weakAfter = pawnWeaknesses(c, us);
  f.structure = (weakBefore.doubled - weakAfter.doubled) + (weakBefore.isolated - weakAfter.isolated) * 0.7;
  const mobAfter = mobility(c, us);
  f.mobility = mobAfter == null ? 0 : mobAfter - mobBefore;
  // New threats: enemy pieces that are now loose (and weren't before)
  const enemyHangingAfter = hangingPieces(c, them).reduce((a, h) => a + h.value, 0);
  f.threat = Math.max(0, enemyHangingAfter - enemyHangingBefore);
  f.wing = tx <= 2 ? 'queenside' : tx >= 5 ? 'kingside' : 'center';
  f.tags = featureTags(f, m);
  return f;
}

function featureTags(f, m) {
  const t = [];
  if (f.mate) t.push('checkmate');
  else if (f.check) t.push('check');
  if (f.capture) t.push(`captures a ${NAME[f.captured]}`);
  if (f.castle) t.push('castles the king to safety');
  if (f.promotion) t.push('promotes a pawn');
  if (f.develop) t.push('develops a piece');
  if (f.center === 1) t.push('takes the center');
  if (f.kingAttack >= 2) t.push('adds pressure near the enemy king');
  if (f.pawnStorm && !f.center) t.push('pawn storm toward the enemy king');
  if (f.threat >= 300) t.push('creates a threat to win material');
  if (f.sacrifice >= 200) t.push(`offers the ${NAME[m.piece]} as a sacrifice`);
  else if (f.hangs && !f.capture) t.push(`leaves the ${NAME[m.piece]} attacked`);
  if (f.trade) t.push('offers a trade');
  if (f.passedPush) t.push('pushes a passed pawn');
  if (f.weakensKing) t.push('loosens its own king cover');
  if (f.retreat) t.push('retreats');
  if (f.leavesHanging >= 300) t.push('leaves another piece undefended');
  if (!t.length) t.push(f.mobility > 3 ? 'improves piece activity' : 'quiet move');
  return t;
}

export function describePosition(fen, me) {
  const c = new Chess(fen);
  const them = other(me);
  const m = material(c);
  const diff = m[me] - m[them];
  const phase = gamePhase(c);
  const ks = { [me]: kingSafety(c, me), [them]: kingSafety(c, them) };
  const hang = { [me]: hangingPieces(c, me), [them]: hangingPieces(c, them) };
  const passed = { [me]: passedPawns(c, me), [them]: passedPawns(c, them) };
  return { phase, materialDiff: diff, materialText: materialText(diff), ks, hang, passed, inCheck: c.inCheck(), turn: c.turn() };
}

export function materialText(diff) {
  const a = Math.abs(diff);
  if (a < 80) return 'material is level';
  const what = a >= 850 ? 'a queen' : a >= 450 ? 'a rook' : a >= 280 ? 'a piece' : a >= 180 ? 'two pawns' : 'a pawn';
  return diff > 0 ? `we are up ${what}` : `we are down ${what}`;
}

export function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined };
}

export function pvToSan(fen, pv, max = 6) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, max)) {
    try { out.push(c.move(uciToMove(u)).san); } catch { break; }
  }
  return out;
}

// Format a SAN line with move numbers, e.g. "12...Nf5 13.Bxf5 exf5"
export function formatLine(fen, sans) {
  const parts = fen.split(' ');
  let turn = parts[1];
  let num = +parts[5];
  const out = [];
  sans.forEach((s, i) => {
    if (turn === 'w') out.push(`${num}.${s}`);
    else out.push(i === 0 ? `${num}...${s}` : s);
    if (turn === 'b') num++;
    turn = other(turn);
  });
  return out.join(' ');
}

// Material swing along a principal variation (from the mover's point of view)
export function materialSwing(fen, pv, plies = 6) {
  const c = new Chess(fen);
  const me = c.turn();
  const m0 = material(c);
  const base = m0[me] - m0[other(me)];
  for (const u of pv.slice(0, plies)) { try { c.move(uciToMove(u)); } catch { break; } }
  const m1 = material(c);
  return m1[me] - m1[other(me)] - base;
}

// Win probability (0-100) from a centipawn score, same curve Lichess uses
export function winPct(cp) {
  const c = Math.max(-1500, Math.min(1500, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

export function moveAccuracy(wpBefore, wpAfter) {
  const a = 103.1668 * Math.exp(-0.04354 * Math.max(0, wpBefore - wpAfter)) - 3.1669;
  return Math.max(0, Math.min(100, a));
}

export function fmtEval(cp, mate) {
  if (mate != null && mate !== 0) return (mate > 0 ? '#' : '#-') + Math.abs(mate);
  const v = cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}
