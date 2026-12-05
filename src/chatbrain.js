// Answers the player's chat questions from real game facts (works with or without an AI model).
import { Chess } from 'chess.js';
import { uciToMove, pvToSan, formatLine, fmtEval, materialSwing, moveFeatures, describePosition, NAME, COLOR_NAME, other } from './chessutil.js';
import { buildFacts, templateExplanation, CLASSES } from './commentary.js';

const pick = (a) => a[Math.floor(Math.random() * a.length)];

/**
 * Collect everything a person could reasonably ask about, using the engine where needed.
 * env: { S, profile, engine, refAnalyze, completeRecord, bookLine }
 */
export async function gatherFacts(env) {
  const { S } = env;
  const fen = S.game.fen();
  const f = { fen, over: S.over, moveCount: S.records.length, botName: S.bot.name, botColor: COLOR_NAME[S.botColor], meColor: COLOR_NAME[S.me] };
  const ref = await env.refAnalyze(fen);
  if (ref?.length) {
    const sideCp = ref[0].cp; // side to move
    const botCp = S.game.turn() === S.botColor ? sideCp : -sideCp;
    f.botCp = botCp;
    f.evalWhite = fmtEval(S.game.turn() === 'w' ? sideCp : -sideCp, ref[0].mate == null ? null : S.game.turn() === 'w' ? ref[0].mate : -ref[0].mate);
    f.mate = ref[0].mate;
    if (S.game.turn() === S.me) {
      const best = ref[0];
      f.bestForPlayer = { san: pvToSan(fen, [best.uci], 1)[0], line: formatLine(fen, pvToSan(fen, best.pv, 5)), from: best.uci.slice(0, 2), features: moveFeatures(fen, uciToMove(best.uci)) };
    }
  }
  const pos = describePosition(fen, S.botColor);
  f.phase = pos.phase;
  f.materialForBot = pos.materialDiff;
  f.playerHanging = pos.hang[S.me].map((h) => `${NAME[h.type]} on ${h.square}`);
  f.botHanging = pos.hang[S.botColor].map((h) => `${NAME[h.type]} on ${h.square}`);
  f.playerKing = pos.ks[S.me];
  f.threat = await botThreat(env);
  const lastBot = [...S.records].reverse().find((r) => r.mover === S.botColor);
  const lastMe = [...S.records].reverse().find((r) => r.mover === S.me);
  if (lastBot) f.lastBot = { san: lastBot.san, reasoning: lastBot.reasoning, plan: lastBot.plan, book: lastBot.book };
  if (lastMe) {
    await env.completeRecord(lastMe);
    const facts = buildFacts(lastMe);
    f.lastMe = { san: lastMe.san, cls: lastMe.cls, label: CLASSES[lastMe.cls]?.label, accuracy: lastMe.accuracy, explanation: templateExplanation(facts), bestMove: facts.bestMove, punishment: facts.punishment };
  }
  f.opening = env.bookLine || null;
  f.botRating = Math.round(S.liveRating);
  f.adaptive = S.adaptive;
  f.playerRating = env.profile.rating;
  f.accuracy = env.accuracy();
  f.plan = env.plan || lastBot?.plan || null;
  return f;
}

/** What would the bot play if it could move twice? That is its threat. */
async function botThreat(env) {
  const { S } = env;
  if (S.over) return null;
  const g = S.game;
  let fen = g.fen();
  if (g.turn() === S.me) {
    if (g.inCheck()) return { inCheck: true };
    const parts = fen.split(' ');
    parts[1] = S.botColor; parts[3] = '-';
    fen = parts.join(' ');
    try { new Chess(fen); } catch { return null; }
  } else {
    return null; // bot to move — it's thinking right now
  }
  const lines = await env.engine.analyze(fen, { multipv: 1, depth: 10, movetime: 600 });
  if (!lines?.length) return null;
  const l = lines[0];
  const sans = pvToSan(fen, l.pv, 4);
  const swing = materialSwing(fen, l.pv, 4);
  const feat = moveFeatures(fen, uciToMove(l.uci));
  return {
    san: sans[0], line: formatLine(fen, sans).replace(/^\d+\.(\.\.)?/, ''), mateIn: l.mate > 0 ? l.mate : null,
    wins: swing >= 150 ? Math.round(swing / 100) : 0, tags: feat?.tags || [],
    serious: (l.mate > 0) || swing >= 150,
  };
}

/** Rule-based reply. Returns a string, always about the actual question. */
export function ruleReply(text, f, personality) {
  const t = text.toLowerCase().trim();
  const P = personality || 'friendly';
  const voice = (lines) => lines[P] || lines.friendly;
  const has = (re) => re.test(t);
  const sanInText = text.match(/\b(O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b/);

  // insults / banter
  if (has(/clanker|trash|garbage|stupid|dumb|noob|bad bot|you suck|sucks|idiot|robot|loser/)) {
    const ahead = (f.botCp ?? 0) > 150, behind = (f.botCp ?? 0) < -150;
    return pick(voice({
      friendly: [ahead ? "Ouch! Bold words from the side that's behind, though 😅" : behind ? "Fair — you're outplaying me right now. Let's see if I can fight back!" : "Ouch 😅 I'm trying my best over here!"],
      cocky: [ahead ? `Big talk for someone down ${evalWord(f.botCp)}. Check the board 😏` : behind ? "Okay, you're winning. Don't get comfortable." : "Clanker? This clanker is about to take your queen."],
      professor: ["Let us keep the discussion on the board, where the evidence is."],
      stoic: [ahead ? 'The board disagrees.' : 'We will see.'],
      playful: ['Beep boop, insult received 🤖 Counter-attack loading…'],
    }));
  }
  if (has(/^(hi|hello|hey|yo|sup)\b/)) return pick(voice({ friendly: ['Hey! Having fun so far?'], cocky: ['Oh, now you want to chat? Focus 😏'], professor: ['Hello. Ask me anything about the position.'], stoic: ['Hello.'], playful: ['Heyyy 👋'] }));
  if (has(/\b(gg|good game|well played|wp)\b/)) return f.over ? 'GG! 🤝 Want a rematch?' : 'Thanks — but it isn\'t over yet!';
  if (has(/thank/)) return 'Anytime!';
  if (has(/joke|funny/)) return pick(['Why did the pawn get promoted? It went the extra mile — all six squares of it.', 'I asked my knight for directions. It said: two forward, one sideways.', "My favourite exercise? Rook push-ups. They're very straightforward."]);
  if (has(/how are you|how'?s it going/)) return (f.botCp ?? 0) > 150 ? 'Pretty great, judging by this position 😄' : (f.botCp ?? 0) < -150 ? "Honestly? Sweating a little. You're playing well." : "Good! It's a tense game.";
  if (has(/who are you|are you (a bot|an ai|human|real)|what are you/)) return `I'm ${f.botName} — a chess engine with a strategist brain on top. The engine calculates, the strategist picks the plan and the move. And I talk too much.`;

  // hints / best move
  if (has(/hint|help me|what should i|what do i do|best move|what('?s| is) good|what would you play|any ideas|suggest/)) {
    if (f.over) return 'The game is over — open the Moves tab and click a move to see what was best.';
    if (!f.bestForPlayer) return "It's my move right now — ask again on your turn.";
    const spoil = has(/best move|just tell|exact/);
    const b = f.bestForPlayer;
    if (spoil) return `Honestly? ${b.san}. ${b.features?.tags?.length ? `It ${b.features.tags.join(', ')}.` : ''} A likely line is ${b.line}.`;
    return `Look at your ${pieceAt(f.fen, b.from)} on ${b.from}. ${b.features?.tags?.[0] ? `There's a move that ${b.features.tags[0]}.` : ''} (Ask "best move?" if you want the exact move.)`;
  }

  // threats
  if (has(/threat|threaten|what are you (doing|planning|going to|gonna)|what('?s| is) your (idea|plan)|what do you want|trap|danger|am i in trouble|should i worry/)) {
    const parts = [];
    if (f.threat?.inCheck) return "You're in check — deal with that first!";
    if (f.threat?.mateIn) parts.push(`I'm threatening mate: ${f.threat.line}.`);
    else if (f.threat?.serious) parts.push(`If you ignore it, I play ${f.threat.san} and win about ${f.threat.wins} point${f.threat.wins > 1 ? 's' : ''} of material (${f.threat.line}).`);
    else if (f.threat?.san) parts.push(`No direct threat right now. Given a free move I'd like ${f.threat.san} — it ${f.threat.tags.join(', ')}.`);
    if (f.playerHanging.length) parts.push(`Also, your ${f.playerHanging.join(' and ')} ${f.playerHanging.length > 1 ? 'are' : 'is'} loose.`);
    if (f.plan) parts.push(`Long term, my plan is to ${f.plan}.`);
    return parts.join(' ') || "Nothing concrete yet — I'm still building up.";
  }

  // asking about a specific move by name
  if (sanInText && has(/why|good|bad|explain|mistake|blunder|was/)) {
    const want = sanInText[1].replace(/[+#]/, '');
    if (f.lastBot && f.lastBot.san.replace(/[+#]/, '') === want) return whyBot(f);
    if (f.lastMe && f.lastMe.san.replace(/[+#]/, '') === want) return aboutMyMove(f);
    return `For any earlier move, click it in the Moves tab — I'll walk you through ${sanInText[1]} there.`;
  }

  // about the player's last move
  if (has(/my (last )?move|how (was|did) (that|i)|was (that|it) (good|bad|ok|a mistake|a blunder)|did i (blunder|mess)|rate my/)) return aboutMyMove(f);

  // why did you play
  if (has(/why|reason|what was that|what's the idea|explain (your|that)/)) return whyBot(f);

  // evaluation
  if (has(/who('?s| is) winning|eval|score|advantage|how am i doing|am i winning|am i losing|position/)) {
    if (f.botCp == null) return 'Give me a second to look at it…';
    const c = f.botCp;
    const word = Math.abs(c) < 40 ? 'dead equal' : Math.abs(c) < 120 ? 'roughly balanced' : Math.abs(c) < 300 ? 'a clear edge' : Math.abs(c) < 800 ? 'a big advantage' : 'a winning position';
    const who = Math.abs(c) < 120 ? '' : c > 0 ? ' — for me' : ' — for you';
    const mat = Math.abs(f.materialForBot) >= 80 ? ` Material: ${f.materialForBot > 0 ? 'I am' : 'you are'} up ${evalWord(Math.abs(f.materialForBot))}.` : ' Material is level.';
    return `It's ${word}${who} (${f.evalWhite} from White's side).${mat}`;
  }

  if (has(/opening|what is this|what line/)) return f.opening ? `This is the ${f.opening}. ${f.phase === 'opening' ? "We're still in it." : "We've left the book now."}` : "We're out of any named opening I know — it's original territory now.";
  if (has(/your (rating|elo|level)|how (good|strong) are you/)) return f.adaptive ? `I'm playing at about ${f.botRating} — I adjust to match you, so it changes as you improve.` : `I play at about ${f.botRating}.`;
  if (has(/my (rating|elo|level)|how good am i|accuracy/)) return `Your rating here is ${f.playerRating ?? 'not set yet'}${f.accuracy != null ? `, and your accuracy this game is ${f.accuracy.toFixed(0)}%` : ''}.`;
  if (has(/draw\?|offer.*draw/)) return 'Use the ½ Offer draw button — I\'ll think about it.';
  if (has(/how (do|does) .*(move|work)|rules|castl|en passant|promot/)) return rulesAnswer(t);

  // Fallback: still useful, never a grunt
  return pick(voice({
    friendly: ["Ha! I didn't quite get that. You can ask me why I played a move, what I'm threatening, who's winning, or for a hint."],
    cocky: ["Not sure what you mean. Ask me something real — like what I'm threatening. You should be worried."],
    professor: ['I did not follow. You may ask: why a move was played, what is threatened, who stands better, or for a hint.'],
    stoic: ["I don't follow. Ask about the threat, the evaluation, or my last move."],
    playful: ['Huh? 🤔 Try "what are you threatening?", "why that move?" or "hint please".'],
  }));
}

function whyBot(f) {
  if (!f.lastBot) return "I haven't moved yet!";
  const r = (f.lastBot.reasoning || '').replace(/^(Plan:|New plan:|Plan update:)[^.]*\.\s*/, '').trim();
  const plan = f.lastBot.plan ? `My plan is to ${f.lastBot.plan.replace(/\.$/, '')}. ` : '';
  if (f.lastBot.book) return `${f.lastBot.san} is a normal opening move${f.opening ? ` in the ${f.opening}` : ''} — I know this line.`;
  return `${f.lastBot.san}: ${plan}${r}`.trim();
}

function aboutMyMove(f) {
  if (!f.lastMe) return "You haven't moved yet!";
  const m = f.lastMe;
  if (!m.cls) return `Still checking ${m.san}…`;
  if (['blunder', 'mistake'].includes(m.cls)) return `Honestly, ${m.san} was a ${m.label.toLowerCase()}. ${m.punishment ? `The problem: ${m.punishment}.` : ''} ${m.bestMove ? `${m.bestMove} was better.` : ''}`.trim();
  if (m.cls === 'inaccuracy') return `${m.san} was a bit imprecise${m.bestMove ? ` — ${m.bestMove} was stronger` : ''}, but nothing terrible.`;
  return `${m.san} was ${/^[aeiou]/i.test(m.label) ? 'an' : 'a'} ${m.label.toLowerCase()} move${m.accuracy != null ? ` (${m.accuracy.toFixed(0)}% accuracy)` : ''}. ${m.explanation.split('. ').slice(1, 2).join('. ').replace(/\.?$/, '.')}`.trim();
}

function pieceAt(fen, sq) {
  const p = new Chess(fen).get(sq);
  return p ? NAME[p.type] : 'piece';
}

function evalWord(cp) {
  const a = Math.abs(cp);
  return a >= 750 ? 'a queen' : a >= 450 ? 'a rook' : a >= 280 ? 'a piece' : a >= 180 ? 'two pawns' : 'a pawn';
}

function rulesAnswer(t) {
  if (/castl/.test(t)) return 'Castling: drag your king two squares toward a rook. Allowed if neither has moved, nothing is between them, and the king is not in, through, or into check.';
  if (/en passant/.test(t)) return 'En passant: if a pawn jumps two squares and lands right beside your pawn, you may capture it as if it moved one — but only on the very next move.';
  if (/promot/.test(t)) return 'Promotion: a pawn that reaches the last rank becomes a queen, rook, bishop or knight — you get to pick.';
  return 'Tap a piece and the board shows every legal square for it.';
}

/** Prompt for a real language model, grounded in the same facts. */
export function llmChatMessages(userText, f, bot, personalityText, history) {
  const sys = `You are ${bot.name}, a chess-playing character (${personalityText}). You are playing ${f.botColor} against the user (${f.meColor}) in a casual game, and you can chat. Answer the user's actual question directly and helpfully in 1-4 sentences, in character. You may be playful, but always be useful. Use ONLY the facts below for anything about the position — never invent moves, squares or threats. Give the user's best move only if they ask for a hint or the best move; for a plain "hint", point to the piece and idea without naming the move.`;
  const facts = {
    game_over: f.over, phase: f.phase, evaluation_white_view: f.evalWhite, your_advantage_centipawns: f.botCp,
    your_last_move: f.lastBot, users_last_move: f.lastMe && { san: f.lastMe.san, verdict: f.lastMe.label, better: f.lastMe.bestMove, problem: f.lastMe.punishment },
    your_threat_if_user_ignores_it: f.threat, users_loose_pieces: f.playerHanging, your_loose_pieces: f.botHanging,
    users_best_move: f.bestForPlayer && { san: f.bestForPlayer.san, idea: f.bestForPlayer.features?.tags, line: f.bestForPlayer.line, piece_square: f.bestForPlayer.from },
    opening: f.opening, your_plan: f.plan, your_rating: f.botRating, adaptive: f.adaptive, user_rating: f.playerRating, user_accuracy: f.accuracy && Math.round(f.accuracy),
  };
  const recent = history.slice(-6).map((m) => `${m.who === 'me' ? 'User' : bot.name}: ${m.text}`).join('\n');
  const user = `${sys}\n\nVerified facts (JSON):\n${JSON.stringify(facts)}\n\n${recent ? `Recent chat:\n${recent}\n\n` : ''}User says: "${userText}"\nReply as ${bot.name}:`;
  return [{ role: 'user', content: user }];
}

export { other };
