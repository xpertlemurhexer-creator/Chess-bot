// Playing styles, plans and the preset bot roster.

// Every style is a set of slider values (0-100, trades -100..100).
// Sliders are converted into centipawn-equivalent bonuses per move feature.
export const STYLE_PRESETS = {
  balanced:   { label: 'Balanced',   aggression: 50, positional: 50, solidity: 50, tactics: 50, trades: 0 },
  aggressive: { label: 'Attacker',   aggression: 95, positional: 30, solidity: 15, tactics: 70, trades: -70 },
  positional: { label: 'Positional', aggression: 30, positional: 95, solidity: 55, tactics: 35, trades: 10 },
  defensive:  { label: 'Solid / Defensive', aggression: 10, positional: 55, solidity: 95, tactics: 25, trades: 70 },
  tactical:   { label: 'Trickster',  aggression: 65, positional: 25, solidity: 20, tactics: 95, trades: -40 },
  romantic:   { label: 'Romantic (gambits!)', aggression: 90, positional: 15, solidity: 5, tactics: 85, trades: -90 },
};

export function styleWeights(s) {
  const a = s.aggression / 100, p = s.positional / 100, d = s.solidity / 100, t = s.tactics / 100, tr = s.trades / 100;
  return {
    check: 6 + 18 * a + 10 * t,
    kingAttack: 4 + 10 * a,
    towardKing: 1 + 6 * a,
    pawnStorm: -6 + 22 * a - 10 * d,
    center: 4 + 16 * p,
    develop: 6 + 16 * p + 6 * d,
    mobility: 0.4 + 1.6 * p,
    structure: 2 + 16 * p,
    castle: 10 + 35 * d,
    weakensKing: -(6 + 30 * d),
    kingWalk: -(10 + 30 * d),
    retreat: -(14 * a) + 4 * d,
    trade: 25 * tr,
    queenTrade: 45 * tr,
    threat: 0.02 + 0.07 * t,          // per centipawn of material newly attacked
    sacrifice: -0.05 + 0.08 * (a + t) / 2 - 0.08 * d, // per centipawn sacrificed
    leavesHanging: -0.04 * d,
    passedPush: 6 + 10 * p,
  };
}

export function styleScore(f, w) {
  if (!f) return 0;
  return (
    (f.check ? w.check : 0) +
    w.kingAttack * Math.max(-2, Math.min(4, f.kingAttack)) +
    w.towardKing * Math.max(-2, Math.min(3, f.towardKing)) +
    w.pawnStorm * f.pawnStorm +
    w.center * f.center +
    w.develop * f.develop +
    w.mobility * Math.max(-8, Math.min(10, f.mobility)) +
    w.structure * f.structure +
    (f.castle ? w.castle : 0) +
    w.weakensKing * f.weakensKing +
    w.kingWalk * f.kingWalk +
    w.retreat * f.retreat +
    w.trade * f.trade +
    w.queenTrade * f.queenTrade +
    w.threat * Math.min(900, f.threat) +
    w.sacrifice * Math.min(900, f.sacrifice) +
    w.leavesHanging * Math.min(900, f.leavesHanging) +
    w.passedPush * f.passedPush
  );
}

// ---- Plans: a strategic intention that persists over several moves ----
export const PLANS = {
  'develop':        { text: 'finish development and get the king safe', w: { develop: 30, castle: 45, center: 12 } },
  'center':         { text: 'fight for the center and restrict the opponent', w: { center: 25, mobility: 2, develop: 10 } },
  'kingside-attack':{ text: 'build up an attack against the enemy king', w: { kingAttack: 14, towardKing: 9, pawnStorm: 20, check: 10 } },
  'queenside-play': { text: 'expand on the queenside and create targets there', w: { mobility: 1.5, wingQ: 18, structure: 6 } },
  'improve':        { text: 'improve my worst-placed pieces before committing', w: { mobility: 3, structure: 8, retreat: 0 } },
  'simplify':       { text: 'trade pieces and head for a winning endgame', w: { trade: 30, queenTrade: 50, leavesHanging: -0.05 } },
  'complicate':     { text: 'avoid trades and stir up complications', w: { trade: -30, queenTrade: -50, check: 14, threat: 0.05, kingAttack: 8 } },
  'defend':         { text: 'shore up my king and neutralize the attack', w: { castle: 30, weakensKing: -35, trade: 20, queenTrade: 40, retreat: 4, kingWalk: -20 } },
  'passer':         { text: 'push the passed pawn toward promotion', w: { passedPush: 35, trade: 12 } },
  'king-activity':  { text: 'activate the king and win the endgame', w: { trade: 10, passedPush: 20, kingCentral: 15 } },
};

export function planScore(f, planId) {
  const p = PLANS[planId];
  if (!p || !f) return 0;
  const w = p.w;
  let s = 0;
  for (const [k, v] of Object.entries(w)) {
    if (k === 'wingQ') s += f.wing === 'queenside' && f.piece === 'p' ? v : 0;
    else if (k === 'kingCentral') s += f.piece === 'k' && f.center >= 0 ? v * 0.5 : 0;
    else if (k === 'kingAttack') s += v * Math.max(-2, Math.min(4, f.kingAttack));
    else if (k === 'towardKing') s += v * Math.max(-2, Math.min(3, f.towardKing));
    else if (k === 'mobility') s += v * Math.max(-8, Math.min(10, f.mobility));
    else if (k === 'threat' || k === 'leavesHanging') s += v * Math.min(900, f[k]);
    else if (typeof f[k] === 'boolean') s += f[k] ? v : 0;
    else s += v * (f[k] || 0);
  }
  return s;
}

/** Rule-based plan selection from position facts + style. Keeps the old plan unless it no longer fits. */
export function choosePlan(pos, style, evalCp, current) {
  const me = pos.turn;
  const them = me === 'w' ? 'b' : 'w';
  const myKing = pos.ks[me], theirKing = pos.ks[them];
  const valid = (id) => {
    switch (id) {
      case 'develop': return pos.phase === 'opening' && !myKing.castled;
      case 'defend': return myKing.attackers >= 5 || (myKing.shield <= 1 && pos.phase !== 'endgame' && theirKing.attackers < 4);
      case 'simplify': return evalCp > 180 || pos.materialDiff >= 250;
      case 'complicate': return evalCp < -150;
      case 'passer': return pos.passed[me].length > 0 && pos.phase === 'endgame';
      case 'king-activity': return pos.phase === 'endgame';
      case 'kingside-attack': return pos.phase !== 'endgame' && theirKing.wing !== 'center' || theirKing.attackers >= 4;
      default: return pos.phase !== 'endgame';
    }
  };
  // Urgent situations override everything
  if (myKing.attackers >= 6 && pos.phase !== 'endgame') return 'defend';
  if (current && valid(current) && Math.random() < 0.8) return current;
  const order = [];
  if (pos.phase === 'opening' && !myKing.castled && style.solidity >= 30) order.push('develop');
  if (pos.phase === 'endgame') order.push(pos.passed[me].length ? 'passer' : 'king-activity');
  if (evalCp > 180) order.push(style.trades >= -30 ? 'simplify' : 'kingside-attack');
  if (evalCp < -150) order.push('complicate');
  if (style.aggression >= 60) order.push('kingside-attack');
  if (style.solidity >= 70 && myKing.attackers >= 3) order.push('defend');
  if (style.positional >= 60) order.push(Math.random() < 0.5 ? 'center' : 'queenside-play');
  order.push('center', 'improve', 'kingside-attack');
  return order.find(valid) || 'improve';
}

// ---- Preset bots (all original characters) ----
export const PERSONALITIES = {
  friendly: 'warm, encouraging and chatty; celebrates good moves from either side',
  cocky: 'playfully overconfident trash-talker, but never mean-spirited',
  professor: 'calm chess teacher who explains ideas in plain language',
  stoic: 'quiet and terse, speaks in short sentences, respects good play',
  playful: 'goofy and enthusiastic, loves tricks, uses light humor',
};

export const PRESET_BOTS = [
  { id: 'pip', name: 'Pip', avatar: '🐣', rating: 500, style: 'balanced', personality: 'friendly', chattiness: 70, adaptive: false,
    bio: 'Just learned how the knight moves. Very excited about it.' },
  { id: 'rosa', name: 'Rosa', avatar: '🌹', rating: 900, style: 'romantic', personality: 'playful', chattiness: 70, adaptive: false,
    bio: 'Gambits first, questions later. Will happily throw a pawn at you.' },
  { id: 'brick', name: 'Brick', avatar: '🧱', rating: 1200, style: 'defensive', personality: 'stoic', chattiness: 30, adaptive: false,
    bio: 'Castles early, trades often, waits for you to overreach.' },
  { id: 'blaze', name: 'Blaze', avatar: '🔥', rating: 1450, style: 'aggressive', personality: 'cocky', chattiness: 75, adaptive: false,
    bio: 'Wants your king. Pawn storms are a lifestyle.' },
  { id: 'hal', name: 'Professor Hal', avatar: '🎓', rating: 1750, style: 'positional', personality: 'professor', chattiness: 65, adaptive: false,
    bio: 'Squeezes you slowly. Loves good knights against bad bishops.' },
  { id: 'jinx', name: 'Jinx', avatar: '🃏', rating: 2000, style: 'tactical', personality: 'playful', chattiness: 60, adaptive: false,
    bio: 'Sets traps everywhere. If it looks free, check twice.' },
  { id: 'vesna', name: 'Vesna', avatar: '❄️', rating: 2500, style: 'balanced', personality: 'stoic', chattiness: 25, adaptive: false,
    bio: 'Cold, precise, near-master strength.' },
  { id: 'mirror', name: 'Mirror', avatar: '🪞', rating: 0, style: 'balanced', personality: 'friendly', chattiness: 55, adaptive: true,
    bio: 'Learns your strength and plays right at your level, game after game.' },
];

export function resolveStyle(bot) {
  if (bot.custom) return { ...STYLE_PRESETS.balanced, ...bot.custom, label: 'Custom' };
  return STYLE_PRESETS[bot.style] || STYLE_PRESETS.balanced;
}
