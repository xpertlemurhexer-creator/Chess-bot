import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import { Engine } from './engine.js';
import { BotBrain, thinkTime } from './strategist.js';
import { moveFeatures, uciToMove, winPct, moveAccuracy, fmtEval, material, other, pvToSan, formatLine, COLOR_NAME } from './chessutil.js';
import { buildFacts, templateExplanation, chatLine } from './commentary.js';
import { CLASSES, CLASS_ORDER, classify, explainMove, templateNarrative, sideReport, accuracyOf, levelFor, LEVELS, gradeColor, wpNumbers } from './review.js';
import { gamePhase } from './chessutil.js';
import { PRESET_BOTS, STYLE_PRESETS, PERSONALITIES, PLANS, resolveStyle } from './styles.js';
import { ratingFromAccuracy } from './strength.js';
import { loadProfile, saveProfile, recordGame, setStartingRating, loadBots, saveBots, loadSettings, saveSettings } from './profile.js';
import { llm, MODELS } from './llm.js';
import { sound } from './sound.js';
import { gatherFacts, ruleReply, llmChatMessages } from './chatbrain.js';
import { connectClaude, claudeDownloads } from './claude.js';

// ---------- tiny DOM helpers ----------
const $ = (id) => document.getElementById(id);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
// Two-tap confirmation (works where browser confirm() pop-ups are blocked)
function confirmTap(btn, label, action) {
  if (btn.dataset.armed) { clearTimeout(btn._t); delete btn.dataset.armed; btn.textContent = btn._orig; action(); return; }
  btn._orig = btn.textContent; btn.dataset.armed = '1'; btn.textContent = label;
  btn._t = setTimeout(() => { delete btn.dataset.armed; btn.textContent = btn._orig; }, 3000);
}
function toast(text, ms = 2600) {
  const t = $('toast');
  t.textContent = text; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- state ----------
const settings = loadSettings();
const profile = loadProfile();
let customBots = loadBots();
const engine = new Engine('engine/stockfish-19-lite-single.js');
const brain = new BotBrain(engine);
sound.enabled = settings.sound;

const S = {
  game: new Chess(),
  records: [],
  refCache: new Map(),
  bot: PRESET_BOTS[0],
  style: STYLE_PRESETS.balanced,
  botColor: 'b',
  me: 'w',
  baseRating: 800,
  liveRating: 800,
  adaptive: false,
  over: false,
  thinking: false,
  gid: 0,
  selected: null,
  orientation: 'white',
  losingStreak: 0,
  lastOpts: null,
  hintStage: 0,
};

// ---------- board ----------
const ground = Chessground($('board'), {
  coordinates: true,
  animation: { enabled: true, duration: 220 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: onUserMove } },
  premovable: { enabled: true },
  drawable: { enabled: true },
});

function dests(chess) {
  const d = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!d.has(m.from)) d.set(m.from, []);
    d.get(m.from).push(m.to);
  }
  return d;
}

function syncBoard() {
  const g = S.game;
  const last = S.records.at(-1);
  const myTurn = !S.over && g.turn() === S.me && !S.thinking;
  ground.set({
    fen: g.fen(),
    orientation: S.orientation,
    turnColor: g.turn() === 'w' ? 'white' : 'black',
    check: g.inCheck(),
    lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined,
    viewOnly: false,
    movable: { color: S.over ? undefined : S.me === 'w' ? 'white' : 'black', dests: myTurn ? dests(g) : new Map() },
  });
  updateCaptured();
  updateEvalBar();
}

function updateCaptured() {
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const glyph = { w: { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕' }, b: { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛' } };
  const m = material(S.game);
  const lost = (c) => Object.keys(start).flatMap((t) => Array(Math.max(0, start[t] - (m.pieces[c][t] || 0))).fill(glyph[c][t]));
  const diff = m[S.me] - m[S.botColor];
  const top = $('capTop'), bottom = $('capBottom');
  top.textContent = lost(S.me).join('');
  bottom.textContent = lost(S.botColor).join('');
  if (diff > 50) bottom.append(h('small', {}, `+${Math.round(diff / 100)}`));
  if (diff < -50) top.append(h('small', {}, `+${Math.round(-diff / 100)}`));
}

function updateEvalBar() {
  $('evalBar').classList.toggle('hidden', !settings.showEvalBar);
  if (!settings.showEvalBar) return;
  const fen = S.game.fen();
  const ref = S.refCache.get(fen)?.value;
  if (!ref?.length) return;
  const cpWhite = S.game.turn() === 'w' ? ref[0].cp : -ref[0].cp;
  const pct = winPct(cpWhite);
  const whiteBottom = S.orientation === 'white';
  $('evalFill').style.height = (whiteBottom ? pct : 100 - pct) + '%';
  $('evalFill').style.background = whiteBottom ? '#eee' : '#222';
  $('evalBar').style.background = whiteBottom ? '#333' : '#eee';
  $('evalText').textContent = fmtEval(cpWhite, ref[0].mate == null ? null : S.game.turn() === 'w' ? ref[0].mate : -ref[0].mate);
}

// ---------- reference analysis (for explanations, accuracy, hints) ----------
function refAnalyze(fen) {
  if (S.refCache.has(fen)) return S.refCache.get(fen).promise;
  const entry = { value: null };
  const c = new Chess(fen);
  if (c.isGameOver()) { entry.value = []; entry.promise = Promise.resolve([]); }
  else {
    entry.promise = engine.analyze(fen, { multipv: 3, depth: 13, movetime: 1000 }).then((v) => { entry.value = v || []; if (fen === S.game.fen()) updateEvalBar(); return entry.value; });
  }
  S.refCache.set(fen, entry);
  return entry.promise;
}

function terminalCp(fenAfter, mover) {
  const c = new Chess(fenAfter);
  if (c.isCheckmate()) return 100000;
  if (c.isDraw() || c.isStalemate()) return 0;
  return null;
}

async function completeRecord(rec) {
  if (rec.done) return rec;
  const gid = S.gid;
  const [before, after] = await Promise.all([refAnalyze(rec.fenBefore), refAnalyze(rec.fenAfter)]);
  if (gid !== S.gid || rec.done) return rec;
  const idx = S.records.indexOf(rec);
  const prev = idx > 0 ? S.records[idx - 1] : null;
  const pos = new Chess(rec.fenBefore);
  rec.before = { lines: before };
  rec.after = { lines: after };
  rec.terminalCp = terminalCp(rec.fenAfter, rec.mover);
  rec.phase = rec.book ? 'opening' : gamePhase(pos);
  rec.cls = classify(rec, { legal: pos.moves().length, prevTo: prev ? prev.uci.slice(2, 4) : null });
  if (before?.length) {
    const bestCp = before[0].cp;
    const afterCp = after?.length ? -after[0].cp : rec.terminalCp ?? bestCp;
    rec.accuracy = moveAccuracy(winPct(bestCp), winPct(afterCp));
    rec.evalAfterMover = afterCp;
  }
  rec.done = true;
  renderMoves();
  updateAccuracyChip();
  return rec;
}

function playerAccuracy() {
  return accuracyOf(S.records.filter((r) => r.mover === S.me));
}

function updateAccuracyChip() {
  const acc = playerAccuracy();
  $('meAcc').textContent = acc == null ? 'accuracy —' : `accuracy ${acc.toFixed(0)}%`;
}

// ---------- game flow ----------
function allBots() { return [...PRESET_BOTS, ...customBots]; }

function startGame(opts) {
  S.lastOpts = opts;
  engine.cancelAll();
  S.gid++;
  S.game = new Chess();
  S.records = [];
  S.refCache = new Map();
  S.over = false;
  S.thinking = false;
  S.selected = null;
  S.losingStreak = 0;
  S.hintStage = 0;
  S.bot = opts.bot;
  S.style = opts.styleOverride ? STYLE_PRESETS[opts.styleOverride] : resolveStyle(opts.bot);
  S.me = opts.color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : opts.color;
  S.botColor = other(S.me);
  S.orientation = S.me === 'w' ? 'white' : 'black';
  S.adaptive = opts.strength === 'adapt' || (opts.strength === 'bot' && opts.bot.adaptive);
  const playerR = profile.rating ?? 800;
  S.baseRating = S.adaptive ? playerR + (settings.challenge || 0) : opts.strength === 'custom' ? opts.customRating : opts.bot.rating || playerR;
  S.liveRating = S.baseRating;
  settings.speed = opts.speed || settings.speed;
  saveSettings(settings);
  const botForBrain = opts.styleOverride ? { ...opts.bot, custom: null, style: opts.styleOverride, openingStyle: opts.styleOverride } : opts.bot;
  brain.newGame(botForBrain, S.style, S.botColor);

  $('chat').replaceChildren();
  chatHistory.length = 0;
  renderBotCard();
  renderMoves();
  updateAccuracyChip();
  $('explain').replaceChildren(h('p', { class: 'muted' }, 'Click any move in the Moves tab to get an in-depth explanation.'));
  syncBoard();
  ground.setAutoShapes([]);
  addSys(`New game vs ${S.bot.name} (${Math.round(S.baseRating)}${S.adaptive ? ', adaptive' : ''}) — you play ${COLOR_NAME[S.me]}.`);
  botSays(chatLine('greet', S.bot.personality), 900);
  refAnalyze(S.game.fen());
  if (S.botColor === 'w') setTimeout(() => botTurn(), 1200);
}

function onUserMove(orig, dest) {
  if (S.over || S.game.turn() !== S.me) return syncBoard();
  const piece = S.game.get(orig);
  const isPromo = piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1');
  if (isPromo) return askPromotion(S.me, (p) => playUserMove(orig, dest, p));
  playUserMove(orig, dest);
}

function askPromotion(color, cb) {
  const box = $('promo');
  const glyphs = color === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
  box.replaceChildren(...Object.entries(glyphs).map(([p, g]) => h('button', { onclick: () => { box.classList.add('hidden'); cb(p); } }, g)));
  box.classList.remove('hidden');
}

function playUserMove(from, to, promotion) {
  const fenBefore = S.game.fen();
  let m;
  try { m = S.game.move({ from, to, promotion }); } catch { return syncBoard(); }
  S.hintStage = 0;
  ground.setAutoShapes([]);
  const rec = { san: m.san, uci: m.lan, mover: S.me, fenBefore, fenAfter: S.game.fen(), features: moveFeatures(fenBefore, { from, to, promotion }) };
  S.records.push(rec);
  sound.move(m);
  syncBoard();
  renderMoves();
  completeRecord(rec);
  if (checkGameOver()) return;
  botTurn();
}

function computeRating() {
  let R = S.baseRating;
  if (S.adaptive && settings.adaptInGame) {
    const mine = S.records.filter((r) => r.mover === S.me && r.accuracy != null && !r.book);
    if (mine.length >= 6) R = 0.7 * R + 0.3 * ratingFromAccuracy(playerAccuracy());
    // Keep games close like a person who relaxes when winning and fights when losing
    const ref = S.refCache.get(S.game.fen())?.value;
    if (ref?.length) {
      const ev = ref[0].cp;
      if (ev > 400) R -= Math.min(450, (ev - 400) * 0.7);
      else if (ev < -300) R += 150;
    }
  }
  S.liveRating = Math.max(250, Math.min(2900, R));
  renderBotCard();
  return S.liveRating;
}

async function botTurn() {
  const gid = S.gid;
  S.thinking = true;
  syncBoard();
  setStatus('thinking');
  const t0 = performance.now();
  const fen = S.game.fen();
  const lastRec = S.records.at(-1);
  // We need the evaluation of this position anyway (it classifies the player's move)
  if (lastRec) await completeRecord(lastRec);
  else await refAnalyze(fen);
  if (gid !== S.gid || S.over) return;

  if (shouldResign()) return endGame(S.me === 'w' ? '1-0' : '0-1', `${S.bot.name} resigned`, 'resign');

  const live = settings.showDialogue === 'live';
  const huddle = live ? newHuddle(Math.floor(S.records.length / 2) + 1) : null;
  const rating = computeRating();
  let res;
  try {
    res = await brain.think({
      fen,
      history: S.game.history(),
      rating,
      opponentLast: lastRec ? { san: lastRec.san, cls: lastRec.cls } : null,
      useLLM: settings.useLLMStrategist,
      onDialogue: (who, text) => { if (huddle && gid === S.gid) addHuddleLine(huddle, who, text); },
    });
  } catch (e) {
    console.error(e);
  }
  if (gid !== S.gid || S.over) return;
  if (!res) {
    // Engine failure fallback: play any legal move so the game never hangs
    const ms = S.game.moves({ verbose: true });
    res = { uci: ms[0].lan, san: ms[0].san, dialogue: [], reasoning: '' };
  }
  const wait = thinkTime(settings.speed, res, S.records.length) - (performance.now() - t0);
  if (wait > 0) {
    if (wait > 6000 && Math.random() < 0.3 && (S.bot.chattiness ?? 50) > 40) setTimeout(() => gid === S.gid && S.thinking && botSays(chatLine('thinking', S.bot.personality), 0), 2500);
    await sleep(wait);
  }
  if (gid !== S.gid || S.over) return;

  const m = S.game.move(uciToMove(res.uci));
  const rec = {
    san: m.san, uci: m.lan, mover: S.botColor, fenBefore: fen, fenAfter: S.game.fen(),
    features: res.features || moveFeatures(fen, uciToMove(res.uci)), book: !!res.book,
    reasoning: res.reasoning, plan: res.plan, dialogue: res.dialogue,
  };
  S.records.push(rec);
  S.thinking = false;
  setStatus('');
  sound.move(m);
  syncBoard();
  renderMoves();
  if (!live && settings.showDialogue !== 'never' && res.dialogue?.length) {
    const hd = newHuddle(Math.floor((S.records.length - 1) / 2) + 1, m.san);
    for (const d of res.dialogue) addHuddleLine(hd, d.who, d.text);
  } else if (huddle) huddle.querySelector('summary').textContent = `🧠 Bot huddle → played ${m.san}`;
  if (res.say) botSays(res.say, 400);
  completeRecord(rec);
  if (checkGameOver()) return;
  refAnalyze(S.game.fen()); // pre-compute for hints and player's next move
}

function shouldResign() {
  const ref = S.refCache.get(S.game.fen())?.value;
  if (!ref?.length || S.liveRating < 700) return false;
  const ev = ref[0].cp; // bot's view
  if (ev < -900 || (ref[0].mate != null && ref[0].mate < 0 && ref[0].mate > -4)) S.losingStreak++;
  else S.losingStreak = 0;
  return S.losingStreak >= 3 && S.records.length > 20;
}

function checkGameOver() {
  const g = S.game;
  if (!g.isGameOver()) return false;
  if (g.isCheckmate()) {
    const winner = other(g.turn());
    endGame(winner === 'w' ? '1-0' : '0-1', `Checkmate — ${COLOR_NAME[winner]} wins`);
  } else {
    const why = g.isStalemate() ? 'Stalemate' : g.isThreefoldRepetition() ? 'Threefold repetition' : g.isInsufficientMaterial() ? 'Insufficient material' : 'Fifty-move rule';
    endGame('1/2-1/2', `Draw — ${why}`);
  }
  return true;
}

async function endGame(result, reason, how) {
  if (S.over) return;
  S.over = true;
  S.thinking = false;
  setStatus('');
  const gid = S.gid;
  syncBoard();
  sound.end();
  const score = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (S.me === 'w') ? 1 : 0;
  if (how === 'resign' && score === 1) botSays(chatLine('resign', S.bot.personality), 300);
  else botSays(chatLine(score === 1 ? 'lose' : score === 0 ? 'win' : 'draw', S.bot.personality), 700);
  addSys(`${reason}. Result ${result}.`);

  // Let pending analysis finish for an honest accuracy figure (bounded wait)
  await Promise.race([Promise.all(S.records.filter((r) => r.mover === S.me).map((r) => (r.accuracy == null ? completeRecord(r) : r))), sleep(4000)]);
  if (gid !== S.gid) return;
  const acc = playerAccuracy();
  const myMoves = S.records.filter((r) => r.mover === S.me).length;
  let change = null;
  if (myMoves >= 3 || how !== 'abort') {
    change = recordGame(profile, { score, botRating: S.liveRating, accuracy: acc, moves: myMoves, botName: S.bot.name });
  }
  renderMeRating();
  showGameOver(result, reason, score, acc, change);
  if ($('reviewTab').classList.contains('active')) renderReview();
}

function showGameOver(result, reason, score, acc, change) {
  $('overTitle').textContent = score === 1 ? '🏆 You won!' : score === 0 ? 'You lost' : '½ Draw';
  const rep = sideReport(S.records, S.me, change?.before ?? profile.rating ?? 800);
  const lvlBefore = levelFor(change?.before), lvl = levelFor(change?.after ?? profile.rating);
  const levelUp = change && lvl.index > lvlBefore.index, levelDown = change && lvl.index < lvlBefore.index;
  const body = $('overBody');
  const parts = [
    h('p', {}, reason + '.'),
    h('div', { class: 'over-grid' },
      h('div', { class: 'grade-big', style: `color:${gradeColor(rep.grade)}` }, rep.grade || '—', h('small', {}, 'game grade')),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', {}, acc == null ? '—' : acc.toFixed(1) + '%'), 'accuracy'),
        rep.gameRating ? h('div', { class: 'stat' }, h('b', {}, `~${rep.gameRating}`), 'played like') : null,
        change ? h('div', { class: 'stat' }, h('b', {}, `${change.after}`), `rating (${change.after >= change.before ? '+' : ''}${change.after - change.before})`) : null)),
    levelCard(lvl, levelUp ? `Level up! You reached ${lvl.name} ${lvl.icon}` : levelDown ? `Dropped to ${lvl.name} — you'll be back.` : null),
    classRow(rep.counts),
    rep.keyMoments.length ? h('p', { class: 'small muted' }, 'Key moments: ', ...rep.keyMoments.map((r) => h('a', { href: '#', class: 'km', onclick: (e) => { e.preventDefault(); $('overModal').close(); selectMove(S.records.indexOf(r)); } }, badge(r.cls), ` ${r.san}`))) : null,
  ];
  body.replaceChildren(...parts.filter(Boolean));
  if (levelUp) sound.end();
  $('overModal').showModal();
}

function badge(cls) {
  const c = CLASSES[cls];
  return c ? h('span', { class: 'badge', style: `background:${c.color}`, title: `${c.label}: ${c.desc}` }, c.icon) : h('span', { class: 'muted small' }, '·');
}
function classRow(counts) {
  return h('div', { class: 'class-row' }, ...CLASS_ORDER.filter((k) => counts[k]).map((k) => h('span', { class: 'cr-item', title: CLASSES[k].desc }, badge(k), ` ${counts[k]} ${CLASSES[k].label}`)));
}
function levelCard(lvl, note) {
  return h('div', { class: 'level-card' },
    h('div', { class: 'lvl-head' }, h('span', { class: 'lvl-icon' }, lvl.icon), h('div', {}, h('b', {}, `Level ${lvl.index}: ${lvl.name}`),
      h('div', { class: 'small muted' }, lvl.next ? `${lvl.toNext} rating points to ${lvl.next.name} ${lvl.next.icon}` : 'Top level reached!'))),
    h('div', { class: 'progress' }, h('div', { style: `width:${Math.round(lvl.progress * 100)}%` })),
    note ? h('div', { class: 'lvl-note' }, note) : null);
}

// ---------- chat ----------
function addMsg(kind, text, who) {
  const chat = $('chat');
  const el = h('div', { class: `msg ${kind}` }, who ? h('span', { class: 'who' }, who) : null, text);
  chat.append(el);
  chat.scrollTop = chat.scrollHeight;
  return el;
}
const addSys = (t) => addMsg('sys', t);

function botSays(text, delay = 0) {
  if (!text) return;
  const gid = S.gid;
  setTimeout(async () => {
    if (gid !== S.gid) return;
    const prev = $('botStatus').innerHTML;
    if (!S.thinking) setStatus('typing');
    await sleep(Math.min(2200, 300 + text.length * 22));
    if (gid !== S.gid) return;
    if (!S.thinking) setStatus('');
    addMsg('bot', text, `${S.bot.avatar} ${S.bot.name}`);
    sound.chat();
  }, delay);
}

function newHuddle(moveNo, san) {
  const det = h('details', { class: 'huddle', open: true }, h('summary', {}, san ? `🧠 Bot huddle → played ${san}` : `🧠 Bot huddle (move ${moveNo})…`));
  $('chat').append(det);
  $('chat').scrollTop = $('chat').scrollHeight;
  return det;
}
function addHuddleLine(det, who, text) {
  det.append(h('div', { class: `line ${who}` }, h('b', {}, who === 'engine' ? '⚙ Engine' : '🧠 Strategist'), text));
  $('chat').scrollTop = $('chat').scrollHeight;
}

function setStatus(kind) {
  const el = $('botStatus');
  if (kind === 'thinking') el.replaceChildren(h('span', { class: 'typing' }, 'thinking', h('span', {}, '.'), h('span', {}, '.'), h('span', {}, '.')));
  else if (kind === 'typing') el.replaceChildren(h('span', { class: 'typing' }, 'typing', h('span', {}, '.'), h('span', {}, '.'), h('span', {}, '.')));
  else el.replaceChildren();
}

const chatHistory = [];
$('chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('chatText').value.trim();
  if (!text) return;
  $('chatText').value = '';
  addMsg('me', text);
  chatHistory.push({ who: 'me', text });
  const gid = S.gid;
  if (!S.thinking) setStatus('typing');
  const env = { S, profile, engine, refAnalyze, completeRecord, bookLine: brain.bookLine, plan: brain.planNote, accuracy: playerAccuracy };
  let facts;
  try { facts = await gatherFacts(env); } catch (err) { console.warn(err); facts = null; }
  if (gid !== S.gid) return;
  let reply = null;
  if (facts && llm.ready && settings.useLLMChat) {
    const el = addMsg('bot', '', `${S.bot.avatar} ${S.bot.name}`);
    el.classList.add('cursor');
    try {
      reply = await llm.complete('chat', llmChatMessages(text, facts, S.bot, PERSONALITIES[S.bot.personality] || '', chatHistory.slice(0, -1)),
        { maxTokens: 220, temperature: 0.7, onToken: (t) => { el.lastChild.textContent = t; } });
    } catch (err) { console.warn('chat LLM failed', err); }
    if (!reply) reply = ruleReply(text, facts, S.bot.personality);
    el.lastChild.textContent = reply;
    el.classList.remove('cursor');
    sound.chat();
  } else {
    reply = facts ? ruleReply(text, facts, S.bot.personality) : 'One sec — still looking at the position.';
    await sleep(Math.min(1500, 300 + reply.length * 8));
    if (gid !== S.gid) return;
    addMsg('bot', reply, `${S.bot.avatar} ${S.bot.name}`);
    sound.chat();
  }
  chatHistory.push({ who: 'bot', text: reply });
  if (gid === S.gid && !S.thinking) setStatus('');
});

// ---------- move list & explanations ----------
function renderMoves() {
  const box = $('moves');
  box.replaceChildren();
  const startBlack = S.records[0]?.mover === 'b';
  let num = 1;
  const items = [];
  if (startBlack) items.push(h('div', { class: 'num' }, '1.'), h('div', {}, '…'));
  S.records.forEach((r, i) => {
    if (r.mover === 'w') items.push(h('div', { class: 'num' }, `${num}.`));
    const c = r.cls ? CLASSES[r.cls] : null;
    items.push(h('div', { class: 'mv' + (S.selected === i ? ' sel' : ''), title: c ? `${c.label}: ${c.desc}` : 'analysing…', onclick: () => selectMove(i) },
      h('span', {}, r.san), badge(r.cls)));
    if (r.mover === 'b') num++;
  });
  box.append(...items);
  box.scrollTop = box.scrollHeight;
}

let lineToken = 0;
async function selectMove(i) {
  if (i < 0 || i >= S.records.length) return;
  S.selected = i;
  lineToken++;
  renderMoves();
  switchTab('explainTab');
  const rec = S.records[i];
  showRecPosition(rec, i);
  const box = $('explain');
  const head = h('div', {});
  const body = h('div', { class: 'ex-body' }, h('p', { class: 'muted cursor' }, 'Analysing…'));
  const nav = h('div', { class: 'nav' },
    h('button', { onclick: () => selectMove(i - 1), disabled: i === 0 }, '← Prev'),
    h('button', { onclick: () => selectMove(i + 1), disabled: i === S.records.length - 1 }, 'Next →'),
    h('button', { onclick: backToLive }, '⟲ Live game'));
  box.replaceChildren(nav, head, body);
  await completeRecord(rec);
  if (S.selected !== i) return;
  const c = CLASSES[rec.cls] || {};
  const who = rec.mover === S.me ? 'You' : S.bot.name;
  const moveLabel = `${rec.mover === 'w' ? `${Math.ceil((i + 1) / 2)}.` : `${Math.ceil(i / 2)}...`}${rec.san}`;
  head.replaceChildren(h('h3', {}, badge(rec.cls), `${who}: ${moveLabel}`, h('span', { class: 'cls-chip', style: `border-color:${c.color || '#888'};color:${c.color || '#888'}` }, c.label || '')));
  if (!rec.ex) rec.ex = await explainMove(rec, engine, who);
  if (S.selected !== i) return;
  const ex = rec.ex;

  // arrows: green = best move, red = opponent's best reply
  const shapes = [];
  if (ex.lines.best) shapes.push({ orig: ex.lines.best.pv[0].slice(0, 2), dest: ex.lines.best.pv[0].slice(2, 4), brush: 'green' });
  if (ex.lines.reply && !['best', 'excellent', 'good', 'book', 'forced', 'brilliant', 'great'].includes(rec.cls)) shapes.push({ orig: ex.lines.reply.pv[0].slice(0, 2), dest: ex.lines.reply.pv[0].slice(2, 4), brush: 'red' });
  ground.setAutoShapes(shapes);

  const coach = h('div', { class: 'coach hidden' }, h('b', {}, '🎓 Coach'), h('p', {}));
  const btns = h('div', { class: 'ex-btns' },
    ex.lines.best ? h('button', { onclick: () => playLine(ex.lines.best, rec, i) }, '▶ Play the better line') : null,
    ex.lines.reply ? h('button', { onclick: () => playLine(ex.lines.reply, rec, i) }, '▶ Play what happens next') : null);
  body.replaceChildren(
    h('p', { class: 'verdict' }, ex.verdict),
    winBar(ex.n, rec.mover),
    coach,
    ...ex.sections.map((sec) => h('div', { class: 'ex-sec' }, h('h4', {}, sec.title), h('p', {}, sec.text))),
    h('div', { class: 'lesson' }, h('b', {}, '💡 Lesson: '), ex.lesson),
    btns,
    h('p', { class: 'small muted' }, `Move accuracy: ${rec.accuracy != null ? rec.accuracy.toFixed(0) + '%' : '—'} · ${c.desc || ''}`));

  if (llm.ready && settings.useLLMExplain) {
    coach.classList.remove('hidden');
    const p = coach.lastChild;
    if (rec.narr) { p.textContent = rec.narr; return; }
    p.classList.add('cursor'); p.textContent = 'Thinking…';
    try {
      rec.narr = await llm.complete('explain', explainPrompt(ex, rec), { maxTokens: 380, temperature: 0.5, onToken: (t) => { if (S.selected === i) p.textContent = t; } });
    } catch { rec.narr = null; }
    if (S.selected !== i) return;
    p.classList.remove('cursor');
    if (rec.narr) p.textContent = rec.narr; else coach.classList.add('hidden');
  }
}

function showRecPosition(rec, i) {
  ground.set({ fen: rec.fenAfter, lastMove: [rec.uci.slice(0, 2), rec.uci.slice(2, 4)], viewOnly: i !== S.records.length - 1, check: new Chess(rec.fenAfter).inCheck(), movable: { dests: new Map() } });
}

async function playLine(line, rec, i) {
  const token = ++lineToken;
  const c = new Chess(line.fen);
  ground.setAutoShapes([]);
  ground.set({ fen: line.fen, viewOnly: true, lastMove: undefined });
  await sleep(500);
  for (const u of line.pv) {
    if (token !== lineToken) return;
    let m; try { m = c.move(uciToMove(u)); } catch { break; }
    ground.set({ fen: c.fen(), lastMove: [m.from, m.to], check: c.inCheck() });
    sound.move(m);
    await sleep(850);
  }
  await sleep(1200);
  if (token !== lineToken || S.selected !== i) return;
  showRecPosition(rec, i);
}

function winBar(n, mover) {
  if (!n) return null;
  const who = COLOR_NAME[mover];
  const row = (label, v) => h('div', { class: 'wb-row' }, h('span', { class: 'wb-l' }, label), h('div', { class: 'wb-track' }, h('div', { class: 'wb-fill', style: `width:${v.toFixed(0)}%;background:${mover === 'w' ? '#e9e9e9' : '#555'}` })), h('span', { class: 'wb-v' }, `${v.toFixed(0)}%`));
  return h('div', { class: 'winbar' }, h('div', { class: 'small muted' }, `${who}'s winning chances`), row('with best move', n.wpBest), row('after this move', n.wpAfter));
}

function explainPrompt(ex, rec) {
  const sys = 'You are a warm, expert chess coach talking to a student about ONE move. Write 3-5 sentences of flowing, natural prose (no headings, no bullet points): start with the verdict, explain the concrete reason using the lines provided, and finish with the practical lesson. Use ONLY the verified facts in the JSON — never invent squares, pieces, threats or variations. Quote moves exactly as given.';
  return [{ role: 'system', content: sys }, { role: 'user', content: `Verified facts (JSON):\n${JSON.stringify(ex.facts)}\n\nExplain this move to the student.` }];
}

// ---------- review tab ----------
async function renderReview() {
  const box = $('review');
  if (!S.records.length) { box.replaceChildren(h('p', { class: 'muted' }, 'Play a few moves — the review fills in as the game goes.')); return; }
  const gid = S.gid;
  const prog = h('p', { class: 'muted' }, 'Analysing moves…');
  if (!box.firstChild || box.dataset.gid !== String(gid)) box.replaceChildren(prog);
  box.dataset.gid = gid;
  let done = 0;
  await Promise.all(S.records.map((r) => completeRecord(r).then(() => { done++; prog.textContent = `Analysing moves… ${done}/${S.records.length}`; })));
  if (gid !== S.gid) return;
  const meR = profile.rating ?? S.baseRating;
  const me = sideReport(S.records, S.me, meR), bot = sideReport(S.records, S.botColor, S.liveRating);
  const card = (title, rep) => h('div', { class: 'rv-card' },
    h('div', { class: 'small muted' }, title),
    h('div', { class: 'grade-big', style: `color:${gradeColor(rep.grade)}` }, rep.grade || '—'),
    h('div', {}, h('b', {}, rep.acc == null ? '—' : rep.acc.toFixed(1) + '%'), ' accuracy'),
    h('div', { class: 'small muted' }, rep.gameRating ? `played like ~${rep.gameRating}` : 'not enough moves yet'));
  const table = h('table', { class: 'cls-table' },
    h('tr', {}, h('th', {}, ''), h('th', {}, 'You'), h('th', {}, S.bot.name)),
    ...CLASS_ORDER.map((k) => h('tr', { class: me.counts[k] || bot.counts[k] ? '' : 'zero', title: CLASSES[k].desc },
      h('td', {}, badge(k), ' ', CLASSES[k].label), h('td', {}, me.counts[k]), h('td', {}, bot.counts[k]))));
  const phase = h('table', { class: 'cls-table' },
    h('tr', {}, h('th', {}, 'Phase'), h('th', {}, 'You'), h('th', {}, S.bot.name)),
    ...['opening', 'middlegame', 'endgame'].map((ph) => h('tr', {}, h('td', {}, ph[0].toUpperCase() + ph.slice(1)),
      ...[me, bot].map((rep) => { const x = rep.phases[ph]; return h('td', {}, x ? h('span', { class: 'grade-sm', style: `color:${gradeColor(x.grade)}` }, x.grade || '—') : h('span', { class: 'muted' }, '—')); }))));
  const moments = me.keyMoments.length ? h('div', { class: 'moments' }, h('h4', {}, 'Your key moments'),
    ...me.keyMoments.map((r) => h('button', { class: 'moment', onclick: () => selectMove(S.records.indexOf(r)) }, badge(r.cls), ` ${r.san} — ${CLASSES[r.cls].label}`))) : null;
  const legend = h('details', { class: 'legend' }, h('summary', {}, 'What do the ratings mean?'),
    ...CLASS_ORDER.map((k) => h('div', { class: 'small' }, badge(k), ` ${CLASSES[k].label} — ${CLASSES[k].desc}`)),
    h('p', { class: 'small muted' }, `Grades compare your accuracy with what is typical at your rating (${meR}), so an A means you played well above your level.`));
  const graph = h('div', { class: 'graph' });
  box.replaceChildren(
    h('div', { class: 'rv-cards' }, card('You', me), card(`${S.bot.avatar} ${S.bot.name}`, bot)),
    ...[graph, table, phase, moments, levelCard(levelFor(profile.rating)), legend].filter(Boolean));
  drawGraph(graph);
}

function svgEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
function drawGraph(box) {
  const W = Math.max(240, box.clientWidth || 440), H = 110;
  const pts = [50];
  for (const r of S.records) { const n = wpNumbers(r); const wp = n ? n.wpAfter : 50; pts.push(r.mover === 'w' ? wp : 100 - wp); }
  const x = (i) => (i / Math.max(1, pts.length - 1)) * W, y = (v) => H - (v / 100) * H;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'eval-graph' });
  svg.append(svgEl('rect', { x: 0, y: 0, width: W, height: H, fill: '#3a3f4b' }));
  svg.append(svgEl('path', { d: `M0,${H} ` + pts.map((v, i) => `L${x(i)},${y(v)}`).join(' ') + ` L${W},${H} Z`, fill: '#e9e9e9' }));
  svg.append(svgEl('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, stroke: '#888', 'stroke-dasharray': '3 3' }));
  S.records.forEach((r, i) => {
    if (!['brilliant', 'great', 'miss', 'mistake', 'blunder'].includes(r.cls)) return;
    const dot = svgEl('circle', { cx: x(i + 1), cy: y(pts[i + 1]), r: 5, fill: CLASSES[r.cls].color, stroke: '#111', 'stroke-width': 1.5, style: 'cursor:pointer' });
    const t = svgEl('title', {}); t.textContent = `${r.san} — ${CLASSES[r.cls].label}`; dot.append(t);
    dot.addEventListener('click', () => selectMove(i));
    svg.append(dot);
  });
  box.replaceChildren(svg, h('div', { class: 'small muted' }, 'White’s winning chances over the game — click a dot to jump to that move.'));
}

function backToLive() {
  S.selected = null;
  renderMoves();
  ground.setAutoShapes([]);
  syncBoard();
}

// ---------- controls ----------
$('btnFlip').onclick = () => { S.orientation = S.orientation === 'white' ? 'black' : 'white'; ground.set({ orientation: S.orientation }); updateEvalBar(); };
$('btnResign').onclick = (e) => { if (!S.over && S.records.length) confirmTap(e.currentTarget, 'Tap again to resign', () => endGame(S.me === 'w' ? '0-1' : '1-0', 'You resigned', 'player-resign')); };
$('btnDraw').onclick = async () => {
  if (S.over || S.thinking) return;
  addMsg('me', 'Draw?');
  const ref = await refAnalyze(S.game.fen());
  const evBot = ref?.length ? (S.game.turn() === S.botColor ? ref[0].cp : -ref[0].cp) : 0;
  const accept = (Math.abs(evBot) < 50 && S.records.length > 50) || evBot < -150;
  if (accept) { botSays('Okay, a draw it is. 🤝', 400); setTimeout(() => endGame('1/2-1/2', 'Draw agreed'), 900); }
  else botSays(evBot > 150 ? 'No thanks — I like my position.' : "Let's play on a bit.", 400);
};
$('btnUndo').onclick = () => {
  if (S.over || S.thinking || S.records.length < 1) return;
  let n = S.game.turn() === S.me ? 2 : 1;
  if (S.records.length < n) n = S.records.length;
  if (S.records.at(-n)?.mover !== S.me) return;
  for (let k = 0; k < n; k++) { S.game.undo(); S.records.pop(); }
  addSys('You took back a move.');
  if (Math.random() < 0.5) botSays(({ cocky: 'Fine, have a mulligan. 🙄', professor: 'Take your time.', stoic: 'Ok.', playful: 'Do-over! 🔁' })[S.bot.personality] || 'Sure, go ahead.', 300);
  syncBoard();
  renderMoves();
};
$('btnHint').onclick = async () => {
  if (S.over || S.game.turn() !== S.me || S.thinking) return toast('Hints are available on your turn.');
  const ref = await refAnalyze(S.game.fen());
  if (!ref?.length) return;
  const best = ref[0];
  const f = moveFeatures(S.game.fen(), uciToMove(best.uci));
  S.hintStage++;
  if (S.hintStage === 1) {
    const p = S.game.get(best.uci.slice(0, 2));
    ground.setAutoShapes([{ orig: best.uci.slice(0, 2), brush: 'green' }]);
    addMsg('sys', `💡 Coach: look at your ${({ p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' })[p.type]} on ${best.uci.slice(0, 2)}. Idea: it ${f.tags[0]}. (Press Hint again to see the move.)`);
  } else {
    ground.setAutoShapes([{ orig: best.uci.slice(0, 2), dest: best.uci.slice(2, 4), brush: 'green' }]);
    const line = formatLine(S.game.fen(), pvToSan(S.game.fen(), best.pv, 4));
    addMsg('sys', `💡 Coach: ${f.san} — ${f.tags.join(', ')}. Likely line: ${line}.`);
  }
};
$('chkDialogue').onchange = (e) => $('chat').classList.toggle('hide-dialogue', !e.target.checked);

$('btnCopyPgn').onclick = async () => { try { await navigator.clipboard.writeText(pgn()); toast('PGN copied'); } catch { toast('Copy was blocked by the browser'); } };
$('btnDownloadPgn').onclick = () => download(`kibitz-vs-${S.bot.name}.pgn`, pgn(), 'application/x-chess-pgn');
function pgn() {
  const c = new Chess();
  c.header('Event', 'Kibitz casual game', 'Site', 'Kibitz', 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
    'White', S.me === 'w' ? 'You' : `${S.bot.name} (bot)`, 'Black', S.me === 'b' ? 'You' : `${S.bot.name} (bot)`);
  for (const r of S.records) c.move(r.san);
  return c.pgn();
}
async function download(name, text, type = 'application/json') {
  const dl = await claudeDownloads();
  if (dl) { try { await dl.save({ filename: name, data: text }); } catch { toast('Download cancelled'); } return; }
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowLeft') selectMove((S.selected ?? S.records.length) - 1);
  if (e.key === 'ArrowRight') { if (S.selected != null && S.selected < S.records.length - 1) selectMove(S.selected + 1); else backToLive(); }
});

// ---------- tabs & modals ----------
function switchTab(id) {
  if (id === 'reviewTab') setTimeout(renderReview, 0);
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === id));
  document.querySelectorAll('.tab-body').forEach((b) => b.classList.toggle('active', b.id === id));
}
document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => switchTab(t.dataset.tab)));
document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openModal(b.dataset.open)));
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));

function openModal(id) {
  if (id === 'newGameModal') renderNewGame();
  if (id === 'botsModal') renderGallery();
  if (id === 'profileModal') renderProfile();
  if (id === 'aiModal') renderAI();
  $(id).showModal();
}

// ---------- bot card ----------
function renderBotCard() {
  $('botAvatar').textContent = S.bot.avatar || '🤖';
  $('botName').textContent = S.bot.name;
  $('botRating').textContent = `(${Math.round(S.liveRating)})`;
  $('botStyle').textContent = S.style.label;
  $('botAdapt').classList.toggle('hidden', !S.adaptive);
  $('botAdapt').textContent = S.adaptive ? `adapting to you` : '';
  renderMeRating();
}
function renderMeRating() {
  $('meRating').textContent = profile.rating ? `(${profile.rating})` : '';
  const l = levelFor(profile.rating);
  $('meLevel').textContent = profile.rating ? `${l.icon} ${l.name}` : '';
  $('meLevel').title = l.next ? `Level ${l.index} — ${l.toNext} points to ${l.next.name}` : `Level ${l.index}`;
}

// ---------- new game modal ----------
let ngSelected = null;
function botTile(bot, { onSelect, selected, actions } = {}) {
  const st = resolveStyle(bot);
  return h('div', { class: 'bot-tile' + (selected ? ' sel' : ''), onclick: () => onSelect?.(bot) },
    h('div', { class: 'bt-head' }, h('span', { class: 'bt-av' }, bot.avatar || '🤖'),
      h('div', {}, h('div', { class: 'bt-name' }, bot.name), h('div', { class: 'small muted' }, bot.adaptive ? 'Adaptive' : `${bot.rating}`, ' · ', st.label))),
    h('div', { class: 'bt-bio' }, bot.bio || ''),
    actions ? h('div', { class: 'bt-actions' }, actions) : null);
}
function renderNewGame() {
  const bots = allBots();
  if (!ngSelected) ngSelected = S.bot || bots[0];
  $('ngBots').replaceChildren(...bots.map((b) => botTile(b, { selected: b.id === ngSelected.id, onSelect: (bb) => { ngSelected = bb; renderNewGame(); } })));
  const sel = $('ngStyle');
  if (sel.options.length === 1) for (const [k, v] of Object.entries(STYLE_PRESETS)) sel.append(h('option', { value: k }, v.label));
  $('ngSpeed').value = settings.speed;
  $('ngStrength').value = ngSelected.adaptive ? 'adapt' : $('ngStrength').value === 'adapt' ? 'bot' : $('ngStrength').value;
}
$('ngStrength').onchange = () => $('ngCustomWrap').classList.toggle('hidden', $('ngStrength').value !== 'custom');
$('ngStart').onclick = () => {
  $('newGameModal').close();
  startGame({
    bot: ngSelected, color: $('ngColor').value, strength: $('ngStrength').value,
    customRating: +$('ngCustom').value || 1200, styleOverride: $('ngStyle').value || null, speed: $('ngSpeed').value,
  });
};
$('overRematch').onclick = () => { $('overModal').close(); startGame({ ...S.lastOpts, color: S.lastOpts.color === 'r' ? 'r' : S.botColor }); };
$('overReview').onclick = () => { $('overModal').close(); switchTab('reviewTab'); };

// ---------- gallery & creator ----------
function botFile(bot) {
  const st = resolveStyle(bot);
  return {
    kibitzBot: 1, name: bot.name, avatar: bot.avatar, bio: bot.bio || '', rating: bot.rating || 1200, adaptive: !!bot.adaptive,
    personality: bot.personality, chattiness: bot.chattiness ?? 50, openingStyle: bot.openingStyle || bot.style || 'balanced',
    style: { aggression: st.aggression, positional: st.positional, solidity: st.solidity, tactics: st.tactics, trades: st.trades },
  };
}
function sanitizeBot(o) {
  if (!o || typeof o !== 'object') throw new Error('Not a bot file');
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, +v)) : d);
  const str = (v, n, d) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : d);
  const s = o.style || {};
  return {
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: str(o.name, 24, 'Imported bot'), avatar: str(o.avatar, 4, '🤖'), bio: str(o.bio, 120, ''),
    rating: num(o.rating, 250, 2900, 1200), adaptive: !!o.adaptive,
    personality: PERSONALITIES[o.personality] ? o.personality : 'friendly', chattiness: num(o.chattiness, 0, 100, 50),
    openingStyle: ['balanced', 'aggressive', 'positional', 'defensive', 'tactical', 'romantic', 'none'].includes(o.openingStyle) ? o.openingStyle : 'balanced',
    custom: { aggression: num(s.aggression, 0, 100, 50), positional: num(s.positional, 0, 100, 50), solidity: num(s.solidity, 0, 100, 50), tactics: num(s.tactics, 0, 100, 50), trades: num(s.trades, -100, 100, 0) },
  };
}
function renderGallery() {
  $('gallery').replaceChildren(...allBots().map((b) => {
    const isCustom = customBots.includes(b);
    const actions = [
      h('button', { onclick: (e) => { e.stopPropagation(); $('botsModal').close(); ngSelected = b; openModal('newGameModal'); } }, '▶ Play'),
      h('button', { title: 'Download bot file', onclick: (e) => { e.stopPropagation(); download(`${b.name.replace(/\W+/g, '_')}.kbot.json`, JSON.stringify(botFile(b), null, 2)); } }, '⬇'),
      h('button', { title: isCustom ? 'Edit' : 'Copy & customise', onclick: (e) => { e.stopPropagation(); openCreator(b, isCustom); } }, isCustom ? '✎' : '⧉'),
      isCustom ? h('button', { title: 'Delete', onclick: (e) => { e.stopPropagation(); confirmTap(e.currentTarget, 'Sure?', () => { customBots = customBots.filter((x) => x !== b); saveBots(customBots); renderGallery(); }); } }, '🗑') : null,
    ];
    return botTile(b, { actions });
  }));
}
$('btnCreateBot').onclick = () => openCreator(null, false);
$('botUpload').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bot = sanitizeBot(JSON.parse(await file.text()));
    customBots.push(bot); saveBots(customBots); renderGallery(); toast(`Imported ${bot.name}`);
  } catch (err) { toast('Could not read that bot file: ' + err.message); }
};

let editing = null;
const SLIDERS = ['aggression', 'positional', 'solidity', 'tactics', 'trades'];
function openCreator(bot, isEdit) {
  editing = isEdit ? bot : null;
  const f = bot ? botFile(bot) : { name: 'My Bot', avatar: '🦊', bio: '', rating: profile.rating || 1200, adaptive: false, personality: 'friendly', chattiness: 50, openingStyle: 'balanced', style: { ...STYLE_PRESETS.balanced } };
  $('creatorTitle').textContent = isEdit ? `Edit ${bot.name}` : bot ? `Customise a copy of ${bot.name}` : 'Create a bot';
  $('cbName').value = isEdit || !bot ? f.name : `${f.name} II`;
  $('cbAvatar').value = f.avatar; $('cbBio').value = f.bio; $('cbRating').value = f.rating; $('cbAdaptive').checked = f.adaptive;
  $('cbPersonality').value = f.personality; $('cbChat').value = f.chattiness; $('cbOpenings').value = f.openingStyle;
  setSliders(f.style);
  $('cbPresets').replaceChildren(...Object.entries(STYLE_PRESETS).map(([k, v]) => h('button', { onclick: () => { setSliders(v); $('cbOpenings').value = k; } }, v.label)));
  updateCreatorLabels();
  $('botsModal').close();
  $('creatorModal').showModal();
}
function setSliders(st) { for (const k of SLIDERS) document.querySelector(`[data-slider=${k}]`).value = st[k]; updateCreatorLabels(); }
function updateCreatorLabels() {
  for (const k of SLIDERS) $('v_' + k).textContent = document.querySelector(`[data-slider=${k}]`).value;
  $('cbRatingVal').textContent = $('cbAdaptive').checked ? 'adaptive' : $('cbRating').value;
  $('cbChatVal').textContent = $('cbChat').value;
}
document.querySelectorAll('#creatorModal input').forEach((i) => i.addEventListener('input', updateCreatorLabels));
function creatorBot() {
  const style = Object.fromEntries(SLIDERS.map((k) => [k, +document.querySelector(`[data-slider=${k}]`).value]));
  return sanitizeBot({ name: $('cbName').value, avatar: $('cbAvatar').value, bio: $('cbBio').value, rating: $('cbRating').value, adaptive: $('cbAdaptive').checked, personality: $('cbPersonality').value, chattiness: $('cbChat').value, openingStyle: $('cbOpenings').value, style });
}
$('cbSave').onclick = () => {
  const bot = creatorBot();
  if (editing) { bot.id = editing.id; customBots[customBots.indexOf(editing)] = bot; }
  else customBots.push(bot);
  saveBots(customBots);
  $('creatorModal').close();
  toast(`${bot.name} saved`);
  ngSelected = bot;
  openModal('botsModal');
};
$('cbDownload').onclick = () => { const b = creatorBot(); download(`${b.name.replace(/\W+/g, '_')}.kbot.json`, JSON.stringify(botFile(b), null, 2)); };

// ---------- profile ----------
function renderProfile() {
  const g = profile.games;
  const wins = g.filter((x) => x.score === 1).length, draws = g.filter((x) => x.score === 0.5).length;
  const accs = g.filter((x) => x.accuracy != null).slice(0, 10);
  const avgAcc = accs.length ? accs.reduce((a, x) => a + x.accuracy, 0) / accs.length : null;
  const pts = [...g].reverse().map((x) => x.after);
  if (profile.rating && !pts.length) pts.push(profile.rating);
  $('profileBody').replaceChildren(...[
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('b', {}, profile.rating ?? '—'), 'current rating'),
      h('div', { class: 'stat' }, h('b', {}, `${wins}/${draws}/${g.length - wins - draws}`), 'wins / draws / losses'),
      h('div', { class: 'stat' }, h('b', {}, avgAcc == null ? '—' : avgAcc.toFixed(1) + '%'), 'avg accuracy (last 10)')),
    profile.rating ? levelCard(levelFor(profile.rating)) : null,
    h('div', { class: 'ladder' }, ...LEVELS.map((L, i) => h('span', { class: 'rung' + (levelFor(profile.rating).index === i + 1 ? ' on' : ''), title: `${L.min}+` }, `${L.icon} ${L.name}`))),
    sparkline(pts),
    h('p', { class: 'small muted' }, 'Your rating moves like a normal rating (wins vs stronger bots count more) and is nudged toward how accurately you actually played. Adaptive bots (like Mirror) play at this level.'),
    h('label', {}, 'Adaptive challenge: ', h('select', { onchange: (e) => { settings.challenge = +e.target.value; saveSettings(settings); } },
      ...[[-200, 'Relaxed (bot ~200 weaker)'], [0, 'Even match'], [150, 'Push me (bot ~150 stronger)'], [300, 'Hard mode (+300)']].map(([v, t]) => h('option', { value: v, selected: settings.challenge === v }, t)))),
    g.length ? h('table', { class: 'games' }, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Opponent'), h('th', {}, 'Result'), h('th', {}, 'Accuracy'), h('th', {}, 'Rating')),
      ...g.slice(0, 15).map((x) => h('tr', {}, h('td', {}, new Date(x.date).toLocaleDateString()), h('td', {}, `${x.botName} (${x.botRating})`), h('td', {}, x.score === 1 ? 'Win' : x.score === 0 ? 'Loss' : 'Draw'), h('td', {}, x.accuracy == null ? '—' : x.accuracy.toFixed(0) + '%'), h('td', {}, `${x.before} → ${x.after}`)))) : h('p', { class: 'muted' }, 'No games yet.'),
  ].filter(Boolean));;
}
function sparkline(pts) {
  if (pts.length < 2) return h('div');
  const W = 600, H = 90, lo = Math.min(...pts) - 20, hi = Math.max(...pts) + 20;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(i / (pts.length - 1)) * W},${H - ((p - lo) / (hi - lo)) * H}`).join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'spark'); svg.setAttribute('preserveAspectRatio', 'none');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d); path.setAttribute('fill', 'none'); path.setAttribute('stroke', '#7fa650'); path.setAttribute('stroke-width', '2.5');
  svg.append(path);
  return svg;
}
$('profReset').onclick = (e) => confirmTap(e.currentTarget, 'Tap again to reset', () => { profile.games = []; profile.rating = null; saveProfile(profile); $('profileModal').close(); $('welcomeModal').showModal(); });

// ---------- AI settings ----------
function renderAI() {
  const sel = $('aiModel');
  if (!sel.options.length) for (const m of MODELS) sel.append(h('option', { value: m.id }, m.label));
  sel.value = settings.model;
  $('aiAuto').checked = settings.autoLoadModel;
  $('aiStrat').checked = settings.useLLMStrategist; $('aiExplain').checked = settings.useLLMExplain; $('aiChat').checked = settings.useLLMChat;
  $('setDialogue').value = settings.showDialogue; $('setEval').checked = settings.showEvalBar; $('setAdapt').checked = settings.adaptInGame; $('setSound').checked = settings.sound;
  renderAIStatus();
}
function renderAIStatus() {
  $('aiDot').className = 'dot ' + (llm.status === 'off' ? 'off' : llm.status);
  $('aiProg').style.width = Math.round((llm.progress || 0) * 100) + '%';
  $('aiText').textContent = llm.status === 'off' ? 'Not loaded — using the built-in rule-based coach.' : llm.provider === 'claude' ? 'Connected to Claude through claude.ai — no download needed.' : llm.status === 'ready' ? `Ready: ${llm.modelId}` : llm.progressText;
  $('aiLoad').disabled = llm.status === 'loading' || llm.provider === 'claude';
  if (llm.provider === 'claude') { $('aiLoad').textContent = 'Connected ✓'; return; }
  $('aiLoad').textContent = llm.ready && llm.modelId !== $('aiModel').value ? 'Switch model' : llm.ready ? 'Loaded ✓' : 'Load model';
}
llm.onChange(() => {
  renderAIStatus();
  if (llm.status === 'ready' && !llm._announced) { llm._announced = true; toast(llm.provider === 'claude' ? 'AI coach connected — chat and explanations now use Claude.' : 'AI coach ready — the bot now thinks with a strategist.'); }
});
$('aiModel').onchange = () => { settings.model = $('aiModel').value; saveSettings(settings); renderAIStatus(); };
$('aiLoad').onclick = () => llm.load($('aiModel').value);
$('aiUnload').onclick = () => llm.unload();
const bindCheck = (id, key, after) => ($(id).onchange = (e) => { settings[key] = e.target.checked; saveSettings(settings); after?.(); });
bindCheck('aiAuto', 'autoLoadModel'); bindCheck('aiStrat', 'useLLMStrategist'); bindCheck('aiExplain', 'useLLMExplain'); bindCheck('aiChat', 'useLLMChat');
bindCheck('setEval', 'showEvalBar', updateEvalBar); bindCheck('setAdapt', 'adaptInGame'); bindCheck('setSound', 'sound', () => (sound.enabled = settings.sound));
$('setDialogue').onchange = (e) => { settings.showDialogue = e.target.value; saveSettings(settings); };

// ---------- boot ----------
document.querySelectorAll('#levelPick button').forEach((b) => (b.onclick = () => {
  setStartingRating(profile, +b.dataset.r);
  $('welcomeModal').close();
  renderMeRating();
  ngSelected = PRESET_BOTS.find((x) => x.adaptive);
  startGame({ bot: ngSelected, color: 'w', strength: 'adapt', speed: settings.speed });
  toast('Playing Mirror — an adaptive bot. Try “Bots” for other opponents.', 4000);
}));

window.kibitz = { S, engine, llm, settings }; // handy for debugging in the console

connectClaude().then((sample) => {
  if (sample) llm.attachClaude(sample);
  else if (settings.autoLoadModel) llm.load(settings.model);
});
renderAIStatus();
if (profile.rating == null) {
  startGame({ bot: PRESET_BOTS.find((x) => x.adaptive), color: 'w', strength: 'adapt', speed: settings.speed });
  $('welcomeModal').showModal();
} else {
  startGame({ bot: PRESET_BOTS.find((x) => x.adaptive), color: 'r', strength: 'adapt', speed: settings.speed });
}
