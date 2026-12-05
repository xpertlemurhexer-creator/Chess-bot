// Move classification, fact sheets and the rule-based "voice" used when no LLM is loaded.
import { NAME, COLOR_NAME, winPct, fmtEval, formatLine, pvToSan, materialSwing, other } from './chessutil.js';

export const CLASSES = {
  brilliant: { label: 'Brilliant', icon: '!!', color: '#1bada6' },
  great: { label: 'Only move', icon: '!', color: '#5c8bb0' },
  best: { label: 'Best', icon: '★', color: '#7fa650' },
  book: { label: 'Book', icon: '📖', color: '#a88865' },
  excellent: { label: 'Excellent', icon: '👍', color: '#96bc4b' },
  good: { label: 'Good', icon: '✓', color: '#8aa06e' },
  inaccuracy: { label: 'Inaccuracy', icon: '?!', color: '#f0c15c' },
  mistake: { label: 'Mistake', icon: '?', color: '#e58f2a' },
  blunder: { label: 'Blunder', icon: '??', color: '#ca3431' },
};

/**
 * rec: { san, uci, mover, fenBefore, fenAfter, before:{lines}, after:{lines}, features, book }
 * before.lines: engine lines in fenBefore (mover's view); after.lines: lines in fenAfter (opponent's view)
 */
export function classify(rec) {
  if (rec.book) return 'book';
  const b = rec.before?.lines, a = rec.after?.lines;
  if (!b?.length) return null;
  const bestCp = b[0].cp;
  const afterCp = a?.length ? -a[0].cp : rec.terminalCp ?? bestCp;
  const wpLoss = winPct(bestCp) - winPct(afterCp);
  const isBest = b[0].uci === rec.uci || wpLoss <= 0.5;
  const second = b[1] ? winPct(bestCp) - winPct(b[1].cp) : 0;
  const f = rec.features || {};
  if (isBest && f.sacrifice >= 250 && winPct(afterCp) > 40) return 'brilliant';
  if (isBest && second >= 18 && winPct(afterCp) > 25) return 'great';
  if (isBest) return 'best';
  if (wpLoss <= 2.5) return 'excellent';
  if (wpLoss <= 6) return 'good';
  if (wpLoss <= 11) return 'inaccuracy';
  if (wpLoss <= 22) return 'mistake';
  return 'blunder';
}

/** Build a compact, fully verified fact sheet about one move. */
export function buildFacts(rec) {
  const facts = { move: rec.san, mover: COLOR_NAME[rec.mover], classification: rec.cls, tags: rec.features?.tags || [] };
  const b = rec.before?.lines || [];
  const a = rec.after?.lines || [];
  if (b.length) {
    facts.evalBefore = fmtEval(rec.mover === 'w' ? b[0].cp : -b[0].cp, b[0].mate == null ? null : rec.mover === 'w' ? b[0].mate : -b[0].mate);
    if (b[0].uci !== rec.uci) {
      const bestSan = pvToSan(rec.fenBefore, b[0].pv, 5);
      facts.bestMove = bestSan[0];
      facts.bestLine = formatLine(rec.fenBefore, bestSan);
      const swing = materialSwing(rec.fenBefore, b[0].pv, 6);
      if (swing >= 250) facts.bestWins = `the best line wins about ${Math.round(swing / 100)} points of material`;
      if (b[0].mate > 0) facts.bestWins = `the best line forces mate in ${b[0].mate}`;
    }
  }
  if (a.length) {
    const cpWhite = rec.mover === 'w' ? -a[0].cp : a[0].cp;
    const mate = a[0].mate == null ? null : rec.mover === 'w' ? -a[0].mate : a[0].mate;
    facts.evalAfter = fmtEval(cpWhite, mate);
    const reply = pvToSan(rec.fenAfter, a[0].pv, 5);
    facts.opponentBestReply = reply[0];
    facts.expectedLine = formatLine(rec.fenAfter, reply);
    const swing = materialSwing(rec.fenAfter, a[0].pv, 6);
    if (swing >= 250) facts.punishment = `the reply wins about ${Math.round(swing / 100)} points of material`;
    if (a[0].mate > 0) facts.punishment = `the opponent now has mate in ${a[0].mate}`;
    if (a[0].mate < 0) facts.mateFor = `${facts.mover} has a forced mate in ${-a[0].mate}`;
  }
  const f = rec.features;
  if (f) {
    if (f.threat >= 300) facts.threat = 'it attacks an enemy piece that is not properly defended';
    if (f.hangs && !f.capture) facts.risk = `the ${NAME[f.piece]} on ${f.to} can be captured`;
    if (f.leavesHanging >= 300) facts.risk2 = 'another piece is left undefended';
  }
  if (rec.reasoning) facts.botReasoning = rec.reasoning;
  if (rec.plan) facts.botPlan = rec.plan;
  return facts;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Rule-based explanation in plain sentences. */
export function templateExplanation(facts) {
  const s = [];
  const cls = CLASSES[facts.classification]?.label || 'Move';
  const what = facts.tags.filter((t) => t !== 'quiet move');
  s.push(`${facts.move} (${cls.toLowerCase()}) — ${what.length ? `this move ${listJoin(what)}` : 'a quiet, waiting move'}.`);
  switch (facts.classification) {
    case 'brilliant': s.push('It gives up material on purpose, and the engine confirms the sacrifice works.'); break;
    case 'great': s.push('This was the only move that kept the position together; everything else was clearly worse.'); break;
    case 'best': s.push('The engine agrees: this is the top choice here.'); break;
    case 'book': s.push('This is standard opening theory, played by strong players for decades.'); break;
    case 'excellent': case 'good': if (facts.bestMove) s.push(`It's fine, though ${facts.bestMove} was slightly more precise.`); break;
    case 'inaccuracy': s.push(`It's a small slip. ${facts.bestMove ? `${facts.bestMove} was better` : 'There was a better option'}${facts.bestLine ? `, for example ${facts.bestLine}` : ''}.`); break;
    case 'mistake': case 'blunder':
      s.push(`${facts.classification === 'blunder' ? 'This is a serious error.' : 'This gives away a real advantage.'} ${facts.punishment ? `The problem: after ${facts.opponentBestReply}, ${facts.punishment}.` : facts.opponentBestReply ? `The opponent can answer ${facts.opponentBestReply}.` : ''}`);
      if (facts.bestMove) s.push(`Instead, ${facts.bestMove} was the move${facts.bestWins ? ` — ${facts.bestWins}` : ''}.`);
      break;
  }
  if (facts.risk && !['blunder', 'mistake'].includes(facts.classification)) s.push(`Watch out: ${facts.risk}.`);
  if (facts.threat) s.push(`It also creates a threat: ${facts.threat}.`);
  if (facts.botPlan) s.push(`The idea behind it: ${facts.botPlan}.`);
  if (facts.evalBefore && facts.evalAfter) s.push(`Evaluation went from ${facts.evalBefore} to ${facts.evalAfter} (from White's side).`);
  if (facts.expectedLine && !['mistake', 'blunder'].includes(facts.classification)) s.push(`A likely continuation: ${facts.expectedLine}.`);
  return s.join(' ');
}

function listJoin(a) {
  if (a.length <= 1) return a[0] || '';
  return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
}

// ---------- Human-like chat lines per personality ----------
const LINES = {
  greet: {
    friendly: ['Hi! Good luck, have fun 😊', 'Hey there! Ready for a good game?'],
    cocky: ["Oh, a challenger. Let's see what you've got.", 'Try to last more than 20 moves, okay? 😏'],
    professor: ['Good day. Play your ideas, not just moves.', 'Welcome. Let us have an instructive game.'],
    stoic: ['Good luck.', 'Let us begin.'],
    playful: ['Ooh, a new opponent! Watch out for my tricks 🎩', 'Hi hi! I hope you like chaos.'],
  },
  playerBlunder: {
    friendly: ['Oh no, I think you missed something there…', 'Hmm, are you sure about that one?'],
    cocky: ["Thanks for the gift! 🎁", 'Did you mean to do that? Because I like it.'],
    professor: ['Ah — that leaves something loose. Look again at the last move.', 'An instructive error. Count the attackers and defenders next time.'],
    stoic: ['That was a mistake. Look again.', 'You left something loose.'],
    playful: ['Ooooh, juicy! 🍬', 'Wait, really? Yay!'],
  },
  playerGreat: {
    friendly: ['Wow, great move!', 'Nice one, I did not see that coming.'],
    cocky: ['Okay… that was actually decent.', 'Lucky. Probably.'],
    professor: ['Excellent — that is exactly the right idea.', 'Very good. You found the key move.'],
    stoic: ['Strong.', 'Well found.'],
    playful: ['Whoa, sneaky! I respect it 👏', 'Ahh, you got me there!'],
  },
  botWinning: {
    friendly: ["I think I'm doing well here, but keep fighting!"],
    cocky: ['This is going exactly as planned.', 'Feeling good about this one 😎'],
    professor: ['The position now favours me. Look for counterplay.'],
    stoic: ['Advantage.'],
    playful: ['Hehe, things are going my way!'],
  },
  botLosing: {
    friendly: ["You're playing really well, I'm in trouble!"],
    cocky: ["Okay, okay, I'm just getting warmed up.", 'This is a temporary setback.'],
    professor: ['You have the advantage. Convert it carefully.'],
    stoic: ['Difficult position.'],
    playful: ['Uh oh. Uh oh uh oh. 😅'],
  },
  resign: {
    friendly: ['I resign — well played! That was fun.'],
    cocky: ['Fine. You win this one. Rematch?'],
    professor: ['I resign. A well-conducted game on your part.'],
    stoic: ['I resign. Good game.'],
    playful: ['I give up! You squashed me 🏳️'],
  },
  win: {
    friendly: ['Good game! You played some nice moves.'],
    cocky: ['As expected 😎 GG though.'],
    professor: ['Game over. Review the critical moments — that is where improvement lives.'],
    stoic: ['Good game.'],
    playful: ['Wheee, I won! GG!'],
  },
  lose: {
    friendly: ['Congrats, you got me! Great game.'],
    cocky: ['…I let you win. Totally. GG.'],
    professor: ['Well played. You earned that.'],
    stoic: ['Well played.'],
    playful: ['Noooo! GG, you were too good 😭'],
  },
  draw: {
    friendly: ['A draw — fair result!'], cocky: ['A draw. I will take it… this time.'], professor: ['A balanced result.'],
    stoic: ['Draw.'], playful: ['Tie! Everybody wins! 🎉'],
  },
  thinking: {
    friendly: ['Hmm, let me think…'], cocky: ['Interesting… not really, but give me a sec.'], professor: ['A critical moment. Let me consider.'],
    stoic: ['…'], playful: ['Ooh, tricky! Thinking cap on 🧢'],
  },
};

export function chatLine(event, personality = 'friendly') {
  const set = LINES[event];
  if (!set) return null;
  return pick(set[personality] || set.friendly);
}

/** Rule-based "engine ⇄ strategist" dialogue used when no LLM is loaded. */
export function ruleDialogue(ctx) {
  const { chosen, scored, planText, prevPlanText, ply } = ctx;
  const tags = (chosen.features?.tags || []).filter((t) => t !== 'quiet move');
  const out = [];
  if (prevPlanText !== planText) out.push(pick([`New plan: ${planText}.`, `Time to change gears — I want to ${planText}.`, `Plan update: ${planText}.`]));
  else if (Math.random() < 0.3) out.push(pick([`Sticking with the plan: ${planText}.`, `Still trying to ${planText}.`, `Same idea as before — ${planText}.`]));
  const what = tags.length ? listJoin(tags) : 'quietly improves the position';
  if (chosen.loss <= 10) out.push(pick([`${chosen.san} ${what} — and it's the engine's top choice too.`, `${chosen.san}: ${what}. Engine and I agree on this one.`, `I like ${chosen.san} — it ${what}.`]));
  else if (chosen.loss <= 60) out.push(pick([`${chosen.san} ${what}. Only ${(chosen.loss / 100).toFixed(1)} worse than ${scored[0].san} by the numbers, but it fits what I'm trying to do.`, `The engine leans toward ${scored[0].san}, but ${chosen.san} ${what} and suits the plan better.`]));
  else out.push(pick([`I know the engine wants ${scored[0].san}, but ${chosen.san} feels right — it ${what}.`, `Going with my instinct: ${chosen.san}. It ${what}.`]));
  const alt = scored.find((s) => s !== chosen && s.allowed && s.loss < 40);
  if (alt && Math.random() < 0.35) out.push(pick([`${alt.san} was tempting as well.`, `I also considered ${alt.san}.`]));
  return out.join(' ');
}

export { other };
