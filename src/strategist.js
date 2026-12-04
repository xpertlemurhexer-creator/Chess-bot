// The bot's "brain": the engine proposes, the strategist (LLM or rule-based) disposes.
import { Chess } from 'chess.js';
import { moveFeatures, describePosition, uciToMove, pvToSan, formatLine, fmtEval, NAME, COLOR_NAME } from './chessutil.js';
import { strengthParams, scoreCandidates, sampleIndex } from './strength.js';
import { styleWeights, choosePlan, PLANS, PERSONALITIES } from './styles.js';
import { bookMove } from './openings.js';
import { ruleDialogue, chatLine, CLASSES } from './commentary.js';
import { llm, extractJSON } from './llm.js';

export class BotBrain {
  constructor(engine) {
    this.engine = engine;
  }

  newGame(bot, style, botColor) {
    this.bot = bot;
    this.style = style;
    this.weights = styleWeights(style);
    this.color = botColor;
    this.plan = null;
    this.planNote = null;
    this.bookLine = null;
    this.lastSayPly = -99;
  }

  /**
   * ctx: { fen, history (SAN[]), rating, opponentLast: {san, cls}, useLLM, onDialogue(who, text) }
   * Returns { uci, san, reasoning, plan, book, lines, dialogue, say, complexity }
   */
  async think(ctx) {
    const params = strengthParams(ctx.rating);
    const chess = new Chess(ctx.fen);
    const legal = chess.moves({ verbose: true });
    const dialogue = [];
    const talk = (who, text) => { dialogue.push({ who, text }); ctx.onDialogue?.(who, text); };
    const ply = ctx.history.length;

    // 1) Opening repertoire
    const bookKey = this.bot.openingStyle || (this.bot.custom ? 'balanced' : this.bot.style);
    const bm = bookKey === 'none' ? null : bookMove(bookKey, ctx.history, params.bookPlies, this.bookLine);
    if (bm) {
      const m = legal.find((x) => x.san === bm.san);
      if (m) {
        const first = !this.bookLine;
        this.bookLine = bm.name;
        talk('strategist', first ? `${bm.san} — I'll steer toward my favourite ${bm.name}.` : `Still in my ${bm.name} preparation; ${bm.san} is my usual move here.`);
        return { uci: m.lan, san: m.san, book: true, reasoning: `Opening knowledge: a standard move in the ${bm.name}.`, plan: null, dialogue, complexity: 0.2 };
      }
    }

    // 2) Only one legal move
    if (legal.length === 1) {
      talk('engine', `Only one legal move: ${legal[0].san}.`);
      return { uci: legal[0].lan, san: legal[0].san, reasoning: 'It was the only legal move.', dialogue, complexity: 0 };
    }

    // 3) The occasional human "slip" at low levels: a natural-looking move picked by gut feeling
    if (Math.random() < params.slipChance) {
      const natural = legal.filter((m) => m.captured || m.san.includes('+') || (/[NB]/.test(m.piece.toUpperCase()) && m.from[1] === (this.color === 'w' ? '1' : '8')) || m.piece === 'p');
      const m = natural[Math.floor(Math.random() * natural.length)] || legal[0];
      talk('strategist', `${m.san} just looks natural — going with my gut, no deep calculation this time.`);
      return { uci: m.lan, san: m.san, reasoning: 'A gut-feeling move played without calculating.', slip: true, dialogue, complexity: 0.3 };
    }

    // 4) Engine candidates at the bot's depth
    const lines = await this.engine.analyze(ctx.fen, { multipv: params.multipv, depth: params.depth, movetime: params.movetime });
    if (!lines || !lines.length) return null;
    const cands = lines.map((l) => ({ ...l, san: pvToSan(ctx.fen, [l.uci], 1)[0], features: moveFeatures(ctx.fen, uciToMove(l.uci)) })).filter((c) => c.san && c.features);

    const pos = describePosition(ctx.fen, this.color);
    const evalCp = cands[0].cp;
    const prevPlan = this.plan;
    this.plan = choosePlan(pos, this.style, evalCp, this.plan);
    const scored = scoreCandidates(cands, params, this.weights, this.plan);
    const maxW = Math.max(...scored.map((s) => s.weight));
    const plausible = scored.filter((s) => s.allowed && s.weight >= maxW * 0.04).slice(0, 5);

    talk('engine', engineReport(ctx.fen, cands, params.depth));

    let chosen = null, reasoning = null, say = null, planNote = null;
    const complexity = Math.min(1, scored.filter((s) => s.loss < 40).length / 5 + (pos.phase === 'middlegame' ? 0.2 : 0));

    // 5a) LLM strategist
    if (ctx.useLLM && llm.ready && plausible.length > 1) {
      try {
        const res = await withTimeout(this._askLLM(ctx, pos, plausible, evalCp), 25000);
        if (res) {
          const pickSan = String(res.move || '').replace(/[!?]+$/, '').trim();
          const hit = plausible.find((p) => p.san === pickSan || p.san.replace(/[+#]/, '') === pickSan.replace(/[+#]/, ''));
          if (res.plan && PLANS[res.plan]) this.plan = res.plan;
          planNote = res.plan_note || null;
          if (hit) {
            chosen = hit;
            reasoning = res.reason || null;
            const note = planNote ? `Plan: ${planNote.replace(/[.\s]+$/, '')}. ` : '';
            talk('strategist', `${note}${reasoning || ''} → ${hit.san}`.trim());
          } else {
            const other = scored.find((s) => s.san === pickSan);
            const fallback = plausible[sampleIndex(plausible)];
            talk('strategist', `I want to play ${pickSan || '…'}. ${res.reason || ''}`.trim());
            talk('engine', other ? `Vetoed: ${pickSan} loses ${(other.loss / 100).toFixed(1)} pawns (${formatLine(ctx.fen, pvToSan(ctx.fen, other.pv, 4))}). Let's play ${fallback.san} instead — it serves the same plan.` : `${pickSan || 'That'} isn't one of the sound options. Going with ${fallback.san}.`);
            chosen = fallback;
            reasoning = `Wanted ${pickSan}, but the engine found a flaw, so chose ${fallback.san}.`;
          }
          if (res.say && this._mayTalk(ply, ctx.opponentLast)) say = String(res.say).slice(0, 220);
        }
      } catch (e) {
        console.warn('LLM strategist failed, using rules', e);
      }
    }

    // 5b) Rule-based strategist
    if (!chosen) {
      chosen = scored[sampleIndex(scored)];
      const planText = PLANS[this.plan]?.text;
      const text = ruleDialogue({ chosen, scored, planText, prevPlanText: prevPlan ? PLANS[prevPlan]?.text : null });
      talk('strategist', text);
      reasoning = text;
    }
    this.planNote = planNote || PLANS[this.plan]?.text;

    // Rule-based small talk when the LLM didn't speak
    if (!say && ctx.opponentLast && this._mayTalk(ply, ctx.opponentLast)) {
      const c = ctx.opponentLast.cls;
      if (c === 'blunder' || c === 'mistake') say = chatLine('playerBlunder', this.bot.personality);
      else if (c === 'brilliant' || c === 'great') say = chatLine('playerGreat', this.bot.personality);
      else if (ply - this.lastSayPly > 16 && Math.abs(evalCp) > 250) say = chatLine(evalCp > 0 ? 'botWinning' : 'botLosing', this.bot.personality);
    }
    if (say) this.lastSayPly = ply;

    return {
      uci: chosen.uci, san: chosen.san, reasoning, plan: this.planNote, lines, say, dialogue, complexity,
      loss: chosen.loss, features: chosen.features,
    };
  }

  /** People don't comment on every move: talk after notable moments, or now and then. */
  _mayTalk(ply, opp) {
    const chat = (this.bot.chattiness ?? 50) / 100;
    const notable = opp && ['blunder', 'mistake', 'brilliant', 'great'].includes(opp.cls);
    if (notable) return Math.random() < 0.3 + 0.7 * chat;
    const gap = ply - this.lastSayPly;
    return gap >= 6 && Math.random() < chat * 0.45;
  }

  async _askLLM(ctx, pos, plausible, evalCp) {
    const me = this.color, them = me === 'w' ? 'b' : 'w';
    const bot = this.bot;
    const planIds = Object.keys(PLANS);
    const sys = [
      `You are the strategic mind of a chess-playing character named ${bot.name}. Personality: ${PERSONALITIES[bot.personality] || PERSONALITIES.friendly}.`,
      `Playing style: ${this.style.label} (aggression ${this.style.aggression}/100, positional ${this.style.positional}/100, solidity ${this.style.solidity}/100, tactics ${this.style.tactics}/100).`,
      'You do not calculate variations yourself: a chess engine has already checked every candidate below and they are all sound for your level.',
      'Your job is to think like a human player: keep a consistent long-term plan from move to move and choose the candidate that best serves that plan and your style.',
      'Reply with ONLY a JSON object: {"plan": "<plan id>", "plan_note": "<your plan in a few words>", "move": "<SAN exactly as listed>", "reason": "<1-2 sentences why, referring to the plan and the listed facts only>", "say": "<optional short in-character remark to your opponent, or empty>"}',
      `Plan ids: ${planIds.map((id) => `${id} (${PLANS[id].text})`).join('; ')}.`,
    ].join('\n');

    const k = (c) => pos.ks[c];
    const kText = (c) => `${k(c).castled ? `castled on the ${k(c).wing}` : `not castled (on ${k(c).square})`}, ${k(c).shield} shield pawns, ${k(c).attackers} enemy attacks on nearby squares`;
    const moveNo = Math.floor(ctx.history.length / 2) + 1;
    const user = [
      `Move ${moveNo}. You are ${COLOR_NAME[me]}. Phase: ${pos.phase}. Material: ${pos.materialText}. Engine evaluation: ${fmtEval(evalCp)} for you.`,
      `Your king: ${kText(me)}. Opponent's king: ${kText(them)}.`,
      pos.hang[me].length ? `Your loose pieces: ${pos.hang[me].map((h) => `${NAME[h.type]} on ${h.square}`).join(', ')}.` : '',
      pos.passed[me].length ? `Your passed pawns: ${pos.passed[me].join(', ')}.` : '',
      ctx.opponentLast ? `Opponent's last move: ${ctx.opponentLast.san}${ctx.opponentLast.cls ? ` (engine rates it: ${CLASSES[ctx.opponentLast.cls]?.label || ctx.opponentLast.cls})` : ''}.` : '',
      this.plan ? `Your current plan: ${this.plan} — ${this.planNote || PLANS[this.plan].text}.` : 'You have no plan yet.',
      'Candidates (engine-checked):',
      ...plausible.map((p, i) => `${i + 1}. ${p.san} — ${p.loss <= 5 ? 'engine’s top choice' : `${(p.loss / 100).toFixed(1)} pawns below the top choice`}; ${p.features.tags.join(', ')}; likely continuation ${formatLine(ctx.fen, pvToSan(ctx.fen, p.pv, 4))}`),
      'Choose one. JSON only.',
    ].filter(Boolean).join('\n');

    const text = await llm.complete('strategist', [{ role: 'system', content: sys }, { role: 'user', content: user }], { maxTokens: 220, temperature: 0.6, json: true });
    return extractJSON(text);
  }
}

function engineReport(fen, cands, depth) {
  const top = cands.slice(0, 4).map((c) => `${c.san} (${fmtEval(c.cp, c.mate)})`);
  return `Depth ${depth}: best is ${top[0]} for us${top.length > 1 ? `; also ${top.slice(1).join(', ')}` : ''}.`;
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

/** Human-like thinking time in ms. */
export function thinkTime(speed, result, ply) {
  if (speed === 'instant') return 120;
  const factor = speed === 'slow' ? 1.8 : speed === 'fast' ? 0.45 : 1;
  let base;
  if (result.book) base = 700 + Math.random() * 1200;
  else if (result.complexity === 0) base = 400 + Math.random() * 500;
  else {
    const mean = 1400 + 5200 * result.complexity + (ply < 16 ? 0 : 800);
    base = mean * Math.exp((Math.random() - 0.5) * 0.9);
  }
  return Math.min(14000, Math.max(350, base * factor));
}
