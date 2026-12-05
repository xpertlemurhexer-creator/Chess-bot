// Move ratings, game grades, player levels and in-depth move explanations.
import { Chess } from 'chess.js';
import {
  NAME, COLOR_NAME, VAL, winPct, fmtEval, formatLine, pvToSan, materialSwing, uciToMove,
  moveFeatures, hangingPieces, gamePhase, other,
} from './chessutil.js';

// ---------------------------------------------------------------- move classes
export const CLASSES = {
  brilliant:  { label: 'Brilliant',  icon: '!!', color: '#1bada6', good: true,  desc: 'A sound sacrifice: gave up material on purpose, and it works.' },
  great:      { label: 'Great',      icon: '!',  color: '#5c8bb0', good: true,  desc: 'The only good move, or a hard-to-find winning shot.' },
  best:       { label: 'Best',       icon: '★',  color: '#7fa650', good: true,  desc: 'The engine’s top choice.' },
  excellent:  { label: 'Excellent',  icon: '👍', color: '#96bc4b', good: true,  desc: 'Almost as good as the best move.' },
  good:       { label: 'Good',       icon: '✓',  color: '#8aa06e', good: true,  desc: 'A solid move that keeps most of the advantage.' },
  book:       { label: 'Book',       icon: '📖', color: '#a88865', good: true,  desc: 'Known opening theory.' },
  forced:     { label: 'Forced',     icon: '⏩', color: '#8a8f99', good: true,  desc: 'The only legal move.' },
  inaccuracy: { label: 'Inaccuracy', icon: '?!', color: '#f0c15c', good: false, desc: 'A small slip — a better move was available.' },
  mistake:    { label: 'Mistake',    icon: '?',  color: '#e58f2a', good: false, desc: 'Gives away a real part of the advantage.' },
  miss:       { label: 'Miss',       icon: '✗',  color: '#e0607e', good: false, desc: 'Missed a chance to win material or deliver mate.' },
  blunder:    { label: 'Blunder',    icon: '??', color: '#ca3431', good: false, desc: 'A serious error that changes the result.' },
};
export const CLASS_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];

/** Mover's win% with the best move vs. with the move played. */
export function wpNumbers(rec) {
  const b = rec.before?.lines, a = rec.after?.lines;
  if (!b?.length) return null;
  const bestCp = b[0].cp;
  const afterCp = a?.length ? -a[0].cp : rec.terminalCp ?? bestCp;
  const wpBest = winPct(bestCp), wpAfter = winPct(afterCp);
  const wpSecond = b[1] ? winPct(b[1].cp) : wpBest;
  return { bestCp, afterCp, wpBest, wpAfter, loss: Math.max(0, wpBest - wpAfter), secondLoss: wpBest - wpSecond };
}

/**
 * ctx: { legal (number of legal moves), prevTo (square the opponent's last move landed on) }
 */
export function classify(rec, ctx = {}) {
  if (ctx.legal === 1) return 'forced';
  if (rec.book) return 'book';
  const n = wpNumbers(rec);
  if (!n) return null;
  const b = rec.before.lines;
  const f = rec.features || {};
  const isBest = b[0].uci === rec.uci || n.loss <= 0.5;
  const bestSwing = materialSwing(rec.fenBefore, b[0].pv, 6);
  const bestMates = b[0].mate != null && b[0].mate > 0;
  const recapture = f.capture && ctx.prevTo === f.to;

  if (n.loss <= 1.5 && n.wpAfter >= 40 && n.wpBest < 95 && !f.promotion) {
    const sac = f.sacrifice >= 200 || f.leavesHanging >= 300;
    if (sac && !recapture && !f.mate) return 'brilliant';
  }
  if (isBest) {
    // Taking free material is just "best"; "great" is for moves that are hard to see.
    const easyCapture = f.capture && (VAL[f.captured] >= VAL[f.piece] || !f.hangs);
    if (n.secondLoss >= 12 && n.wpAfter >= 25 && !recapture && !easyCapture) return 'great';
    if (!f.capture && bestSwing >= 300 && n.secondLoss >= 6) return 'great';
    return 'best';
  }
  if (n.loss <= 2) return 'excellent';
  if (n.loss <= 5) return 'good';
  // A clear chance (material or mate) existed and was not taken
  if ((bestSwing >= 200 || bestMates) && n.loss >= 8 && n.loss < 30 && n.wpAfter >= 20) return 'miss';
  if (n.loss <= 10) return 'inaccuracy';
  if (n.loss <= 20) return 'mistake';
  if (n.wpAfter >= 80) return 'mistake'; // still completely winning
  return 'blunder';
}

// ---------------------------------------------------------------- levels & grades
export const LEVELS = [
  { min: 0, name: 'Pawn', icon: '♟' },
  { min: 600, name: 'Knight', icon: '♞' },
  { min: 900, name: 'Bishop', icon: '♝' },
  { min: 1200, name: 'Rook', icon: '♜' },
  { min: 1500, name: 'Queen', icon: '♛' },
  { min: 1800, name: 'King', icon: '♚' },
  { min: 2100, name: 'Master', icon: '🏅' },
  { min: 2400, name: 'Grandmaster', icon: '👑' },
];

export function levelFor(rating) {
  const r = rating ?? 0;
  let i = 0;
  while (i + 1 < LEVELS.length && r >= LEVELS[i + 1].min) i++;
  const cur = LEVELS[i], next = LEVELS[i + 1];
  const progress = next ? Math.max(0, Math.min(1, (r - cur.min) / (next.min - cur.min))) : 1;
  return { ...cur, index: i + 1, next, progress, toNext: next ? next.min - r : 0 };
}

function interp(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) if (x <= table[i][0]) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return table[table.length - 1][1];
}
/** Typical accuracy for a player of this rating. */
export function expectedAccuracy(rating) {
  return interp([[250, 40], [450, 54], [750, 64], [1100, 73], [1400, 80], [1700, 85], [1950, 89], [2250, 92.5], [2550, 95.5], [2850, 98]], rating ?? 800);
}
export function ratingFromAccuracy(acc) {
  return Math.round(interp([[35, 250], [50, 450], [60, 750], [70, 1100], [78, 1400], [84, 1700], [88, 1950], [92, 2250], [95, 2550], [98, 2850]], acc));
}
/** Letter grade relative to what's expected at this rating. */
export function gradeFor(acc, rating, counts) {
  if (acc == null) return null;
  const penalty = counts ? Math.min(15, 3.5 * counts.blunder + 1.5 * counts.mistake + 1.5 * counts.miss) : 0;
  const d = acc - penalty - expectedAccuracy(rating);
  const table = [[12, 'A+'], [7, 'A'], [3, 'A-'], [0, 'B+'], [-3, 'B'], [-6, 'B-'], [-9, 'C+'], [-12, 'C'], [-15, 'C-'], [-20, 'D']];
  for (const [min, g] of table) if (d >= min) return g;
  return 'F';
}
export function gradeColor(g) {
  if (!g) return '#888';
  return g[0] === 'A' ? '#55c26b' : g[0] === 'B' ? '#96bc4b' : g[0] === 'C' ? '#f0c15c' : g[0] === 'D' ? '#e58f2a' : '#ca3431';
}

export function accuracyOf(recs) {
  const list = recs.filter((r) => r.accuracy != null && r.cls !== 'book' && r.cls !== 'forced');
  if (!list.length) return null;
  const mean = list.reduce((a, r) => a + r.accuracy, 0) / list.length;
  const harm = list.length / list.reduce((a, r) => a + 1 / Math.max(5, r.accuracy), 0);
  return (mean + harm) / 2;
}

/** Full report for one side. */
export function sideReport(records, color, rating) {
  const mine = records.filter((r) => r.mover === color);
  const counts = Object.fromEntries(CLASS_ORDER.map((k) => [k, 0]));
  for (const r of mine) if (r.cls) counts[r.cls]++;
  const acc = accuracyOf(mine);
  const phases = {};
  for (const ph of ['opening', 'middlegame', 'endgame']) {
    const recs = mine.filter((r) => r.phase === ph);
    const a = accuracyOf(recs);
    const pc = Object.fromEntries(CLASS_ORDER.map((k) => [k, recs.filter((r) => r.cls === k).length]));
    phases[ph] = recs.length ? { acc: a, grade: a == null ? 'Book' : gradeFor(a, rating, pc), moves: recs.length } : null;
  }
  const swings = mine.map((r) => ({ r, loss: wpNumbers(r)?.loss ?? 0 })).filter((x) => x.loss >= 8 || ['brilliant', 'great'].includes(x.r.cls));
  swings.sort((a, b) => (['brilliant', 'great'].includes(b.r.cls) ? 50 : b.loss) - (['brilliant', 'great'].includes(a.r.cls) ? 50 : a.loss));
  return {
    color, moves: mine.length, counts, acc, grade: gradeFor(acc, rating, counts),
    gameRating: acc == null || mine.length < 6 ? null : ratingFromAccuracy(acc), phases,
    keyMoments: swings.slice(0, 4).map((x) => x.r),
  };
}

// ---------------------------------------------------------------- threats (null-move)
/** What would `color` play if it could move again in `fen`? */
export async function nullThreat(engine, fen, color) {
  const c = new Chess(fen);
  if (c.isGameOver()) return null;
  const parts = fen.split(' ');
  if (parts[1] !== color) {
    if (c.inCheck()) return { inCheck: true };
    parts[1] = color; parts[3] = '-';
  }
  const f2 = parts.join(' ');
  try { new Chess(f2); } catch { return null; }
  const lines = await engine.analyze(f2, { multipv: 1, depth: 10, movetime: 600 });
  if (!lines?.length) return null;
  const l = lines[0];
  const sans = pvToSan(f2, l.pv, 4);
  const swing = materialSwing(f2, l.pv, 4);
  const feat = moveFeatures(f2, uciToMove(l.uci));
  return {
    uci: l.uci, san: sans[0], line: sans.join(' '), mateIn: l.mate > 0 ? l.mate : null,
    wins: swing >= 150 ? Math.round(swing / 100) : 0, serious: (l.mate > 0 && l.mate <= 5) || swing >= 150,
    tags: feat?.tags || [],
  };
}

// ---------------------------------------------------------------- explanations
const pieceName = (p) => NAME[p] || 'piece';
const listJoin = (a) => (a.length <= 1 ? a[0] || '' : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const pts = (n) => `${n} point${n === 1 ? '' : 's'}`;

/** Plain-English description of what a move does, with real squares. */
export function describeMove(fen, uci, bad = false) {
  const c = new Chess(fen);
  const us = c.turn(), them = other(us);
  const beforeLoose = new Set(hangingPieces(c, them).map((h) => h.square));
  const f = moveFeatures(fen, uciToMove(uci));
  if (!f) return '';
  const after = new Chess(fen); after.move(uciToMove(uci));
  const newLoose = hangingPieces(after, them).filter((h) => !beforeLoose.has(h.square) && h.square !== f.to);
  const p = pieceName(f.piece);
  const bits = [];
  if (f.castle) bits.push(`castles ${f.uci[2] === 'g' ? 'kingside' : 'queenside'}, tucking the king away and bringing the rook toward the center`);
  else if (f.promotion) bits.push(`promotes the pawn on ${f.to}`);
  else if (f.capture) bits.push(`captures the ${pieceName(f.captured)} on ${f.to} with the ${p}${f.trade ? ' (offering a trade)' : ''}`);
  else if (f.develop) bits.push(`develops the ${p} from ${f.from} to ${f.to}`);
  else if (f.passedPush) bits.push(`pushes the passed pawn to ${f.to}, one step closer to promotion`);
  else if (f.piece === 'p' && f.center) bits.push(`stakes a claim in the center with a pawn on ${f.to}`);
  else if (f.pawnStorm) bits.push(`advances the pawn to ${f.to} to open lines against the enemy king`);
  else if (f.retreat) bits.push(`pulls the ${p} back from ${f.from} to ${f.to}`);
  else if (f.piece === 'k') bits.push(`moves the king to ${f.to}`);
  else bits.push(`moves the ${p} from ${f.from} to ${f.to}`);
  if (f.mate) bits.push('delivers checkmate');
  else if (f.check) bits.push('gives check');
  if (newLoose.length) bits.push(`attacks the ${listJoin(newLoose.map((h) => `${pieceName(h.type)} on ${h.square}`))}`);
  else if (f.kingAttack >= 2 && !f.check) bits.push('adds pressure around the enemy king');
  if (f.weakensKing) bits.push('but loosens the pawn shield in front of its own king');
  if (f.sacrifice >= 200) bits.push(bad ? `but the ${p} on ${f.to} can simply be taken` : `and offers the ${p} as a sacrifice`);
  else if (f.hangs && !f.capture) bits.push(`but leaves the ${p} on ${f.to} where it can be taken`);
  if (f.leavesHanging >= 300) {
    const loose = hangingPieces(after, us).filter((h) => h.square !== f.to).map((h) => `${pieceName(h.type)} on ${h.square}`);
    if (loose.length) bits.push(`and leaves the ${listJoin(loose)} undefended`);
  }
  return bits.join(', ').replace(/, (but|and) /g, ' $1 ');
}

/**
 * Gather everything for an in-depth explanation. Async: runs threat searches.
 * Returns { verdict, sections: [{title, text}], lesson, facts (for the LLM), lines: {best, played} }
 */
export async function explainMove(rec, engine, who) {
  const cls = rec.cls;
  const C = CLASSES[cls] || { label: 'Move' };
  const n = wpNumbers(rec);
  const b = rec.before?.lines || [], a = rec.after?.lines || [];
  const mover = COLOR_NAME[rec.mover], opp = COLOR_NAME[other(rec.mover)];
  const f = rec.features || {};
  const what = describeMove(rec.fenBefore, rec.uci, ['mistake', 'blunder', 'miss'].includes(cls));

  const [threatBefore, threatAfter] = await Promise.all([
    nullThreat(engine, rec.fenBefore, other(rec.mover)).catch(() => null),
    f.mate ? null : nullThreat(engine, rec.fenAfter, rec.mover).catch(() => null),
  ]);

  const best = b[0] && b[0].uci !== rec.uci && !['best', 'brilliant', 'great', 'forced', 'book'].includes(cls) ? b[0] : null;
  const bestSans = best ? pvToSan(rec.fenBefore, best.pv, 6) : null;
  const bestWhat = best ? describeMove(rec.fenBefore, best.uci) : null;
  const bestSwing = best ? materialSwing(rec.fenBefore, best.pv, 6) : 0;
  const reply = a[0] ? pvToSan(rec.fenAfter, a[0].pv, 6) : null;
  const replySwing = a[0] ? materialSwing(rec.fenAfter, a[0].pv, 6) : 0;
  const oppMates = a[0]?.mate != null && a[0].mate > 0;
  const weMate = a[0]?.mate != null && a[0].mate < 0;

  const sections = [];
  sections.push({ title: 'What it does', text: `${rec.san} ${what}.` });

  // Why: the core reasoning
  let why = '';
  switch (cls) {
    case 'brilliant': why = `It looks like it loses material, but it's sound: ${reply?.length ? `if ${opp} accepts with ${reply[0]}, the follow-up ${formatLine(rec.fenAfter, reply)} shows why` : 'the engine confirms the position stays good'}. Giving up material for activity, time or a king attack is the hardest kind of move to find.`; break;
    case 'great': why = n && n.secondLoss >= 12 ? `This was the only move that kept the position together — every other option was clearly worse (the next best would have cost about ${Math.round(n.secondLoss)}% in winning chances).` : `A sharp, hard-to-find move: the follow-up wins material.`; break;
    case 'best': why = `This is exactly what the engine would play.${reply?.length ? ` A likely continuation is ${formatLine(rec.fenAfter, reply)}.` : ''}`; break;
    case 'book': why = 'This is standard opening theory — strong players have played it for decades, so there is nothing to worry about.'; break;
    case 'forced': why = 'It was the only legal move.'; break;
    case 'excellent': case 'good': why = `A solid choice. ${best ? `${bestSans[0]} was a touch more precise, but the difference is small.` : ''}`; break;
    case 'inaccuracy': why = `Not a disaster, but it gives the opponent a little more room.${best ? ` ${bestSans[0]} was more accurate.` : ''}`; break;
    case 'miss': why = `${mover} had a chance here and let it slip. ${best ? `${bestSans[0]} ${bestMates(best) ? `forced mate in ${best.mate}` : `would have won about ${pts(Math.round(bestSwing / 100))} of material`}: ${formatLine(rec.fenBefore, bestSans)}.` : ''}`; break;
    case 'mistake': case 'blunder': {
      const ignoredThreat = threatBefore?.serious && reply?.[0] === threatBefore.san;
      const intro = cls === 'blunder' ? 'This is a serious error.' : 'This gives away a real part of the advantage.';
      let detail;
      if (oppMates) detail = `${opp} now has a forced mate: ${formatLine(rec.fenAfter, reply.slice(0, Math.min(reply.length, a[0].mate * 2 - 1)))}.`;
      else if (replySwing >= 150) detail = `After ${reply[0]}, ${opp} wins about ${pts(Math.round(replySwing / 100))} of material: ${formatLine(rec.fenAfter, reply)}.`;
      else if (reply?.length) detail = `After ${reply[0]}, ${opp} gets a much better position: ${formatLine(rec.fenAfter, reply)}.`;
      else detail = '';
      if (ignoredThreat) detail = `It ignores ${opp}'s threat of ${threatBefore.san}. ${detail}`;
      else if (f.hangs && !f.capture) detail = `The ${pieceName(f.piece)} on ${f.to} isn't safe there. ${detail}`;
      why = `${intro} ${detail}`;
      break;
    }
    default: why = '';
  }
  if (why) sections.push({ title: C.good ? 'Why it works' : "What's wrong with it", text: why.trim() });

  if (best && !['excellent', 'good'].includes(cls)) {
    sections.push({ title: 'Better was', text: `${bestSans[0]} — it ${bestWhat}. Line: ${formatLine(rec.fenBefore, bestSans)}.` });
  } else if (best) {
    sections.push({ title: 'Slightly better', text: `${bestSans[0]} — it ${bestWhat}.` });
  }

  // Threats
  if (threatAfter?.inCheck) { /* the move gave check: covered by "what it does" */ }
  else if (threatAfter?.serious && C.good) {
    sections.push({ title: 'What it threatens', text: threatAfter.mateIn ? `It threatens mate: ${threatAfter.line}.` : `If ${opp} ignores it, ${threatAfter.san} wins about ${pts(threatAfter.wins)} of material (${threatAfter.line}).` });
  }
  if (threatBefore?.serious && !['mistake', 'blunder'].includes(cls)) {
    const handled = !(reply?.[0] === threatBefore.san && replySwing >= 150);
    if (handled) sections.push({ title: 'Defence', text: `${opp} was threatening ${threatBefore.san}${threatBefore.wins ? ` (winning ${pts(threatBefore.wins)})` : threatBefore.mateIn ? ' with mate' : ''}, and this move deals with it.` });
  }
  if (rec.plan) sections.push({ title: 'The plan', text: `${who === 'You' ? 'Your' : `${who}'s`} long-term idea: ${rec.plan.replace(/\.$/, '')}.` });

  const lesson = lessonFor(rec, { threatBefore, reply, replySwing });
  const verdict = verdictLine(rec, n, who);
  const facts = {
    move: rec.san, played_by: who, side: mover, rating: C.label, rating_meaning: C.desc,
    win_chance_before_pct: n ? Math.round(n.wpBest) : null, win_chance_after_pct: n ? Math.round(n.wpAfter) : null,
    eval_after_white_view: a[0] ? fmtEval(rec.mover === 'w' ? -a[0].cp : a[0].cp) : null,
    what_it_does: what, opponent_threat_before: threatBefore?.serious ? `${threatBefore.san} (${threatBefore.mateIn ? 'mate' : `wins ${pts(threatBefore.wins)}`})` : 'none',
    best_move: best ? bestSans[0] : rec.san, best_line: best ? formatLine(rec.fenBefore, bestSans) : null, best_move_does: bestWhat,
    opponent_best_reply_line: reply ? formatLine(rec.fenAfter, reply) : null, material_opponent_wins: replySwing >= 150 ? pts(Math.round(replySwing / 100)) : null,
    mate_after: oppMates ? `${opp} mates in ${a[0].mate}` : weMate ? `${mover} mates in ${-a[0].mate}` : null,
    new_threat: threatAfter?.serious ? `${threatAfter.san}${threatAfter.mateIn ? ' (mate)' : ` wins ${pts(threatAfter.wins)}`}` : null,
    plan: rec.plan || null, bot_reasoning: rec.reasoning || null, lesson,
  };
  return {
    verdict, sections, lesson, facts, n,
    lines: { best: best ? { fen: rec.fenBefore, pv: best.pv.slice(0, 6) } : null, reply: a[0] ? { fen: rec.fenAfter, pv: a[0].pv.slice(0, 6) } : null },
  };
}

function bestMates(l) { return l.mate != null && l.mate > 0; }

function verdictLine(rec, n, who) {
  const cls = rec.cls;
  const s = rec.san;
  const subj = who === 'You' ? 'You' : who;
  switch (cls) {
    case 'brilliant': return `${s}!! — a brilliant sacrifice. ${subj === 'You' ? 'Outstanding!' : 'Ouch.'}`;
    case 'great': return `${s}! — ${subj === 'You' ? 'you found' : `${subj} found`} the key move.`;
    case 'best': return `${s} is the best move.`;
    case 'excellent': return `${s} is excellent — nearly perfect.`;
    case 'good': return `${s} is a good, solid move.`;
    case 'book': return `${s} is a book move.`;
    case 'forced': return `${s} was forced.`;
    case 'inaccuracy': return `${s}?! is an inaccuracy.`;
    case 'mistake': return `${s}? is a mistake.`;
    case 'miss': return `${s} misses a winning chance.`;
    case 'blunder': return `${s}?? is a blunder.`;
    default: return s;
  }
}

/** One practical takeaway for the player. */
export function lessonFor(rec, { threatBefore, reply, replySwing } = {}) {
  const cls = rec.cls, f = rec.features || {};
  const phase = rec.phase || 'middlegame';
  const moveNo = +rec.fenBefore.split(' ')[5];
  const bad = ['mistake', 'blunder', 'miss', 'inaccuracy'].includes(cls);
  if (cls === 'forced') return 'With only one legal move, play it quickly and save your energy.';
  if (cls === 'brilliant') return 'Material isn’t everything: activity, time and king safety can be worth more than a piece.';
  if (cls === 'miss') return 'When your opponent slips, check every Check, Capture and Threat (CCT) before continuing your own plan.';
  if (bad && threatBefore?.serious && reply?.[0] === threatBefore.san) return 'Before each move, ask: “What does my opponent’s last move threaten?”';
  if (bad && f.hangs && !f.capture) return 'Before moving a piece, count attackers and defenders on its new square.';
  if (bad && f.leavesHanging >= 300) return 'When a piece moves, check what it was guarding — it may leave something undefended.';
  if (bad && f.piece === 'q' && moveNo <= 8 && !f.capture) return 'Bringing the queen out early lets the opponent develop with tempo by attacking it.';
  if (bad && phase === 'opening' && 'nb'.includes(f.piece) && !f.develop && !f.capture) return 'In the opening, try to move each piece once before moving one twice.';
  if (f.kingWalk) return 'Keep your king safe in the middlegame — castle instead of walking it around.';
  if (f.weakensKing) return 'Pawns can’t move backwards: each push in front of your castled king leaves permanent holes.';
  if (bad && replySwing >= 150) return 'Look one move deeper: after your move, what is your opponent’s best capture?';
  if (cls === 'great') return 'In critical positions, slow down — here only one move worked.';
  if (f.castle) return 'Castling early keeps your king safe and connects your rooks.';
  if (f.develop) return 'Developing pieces toward the center is the fastest route to a good position.';
  if (f.passedPush) return 'Passed pawns must be pushed!';
  if (f.trade && cls !== 'inaccuracy') return 'When ahead in material, trading pieces brings you closer to a winning endgame.';
  if (cls === 'inaccuracy') return 'Small slips add up — compare two or three candidate moves before choosing.';
  if (cls === 'mistake' || cls === 'blunder') return 'Slow down in tense positions and double-check your opponent’s forcing replies.';
  return 'Keep improving your worst-placed piece when nothing forcing is available.';
}

/** Simple, readable coach paragraph when no AI model is available. */
export function templateNarrative(ex) {
  return [ex.verdict, ...ex.sections.slice(0, 2).map((s) => s.text)].join(' ');
}

export { gamePhase };
