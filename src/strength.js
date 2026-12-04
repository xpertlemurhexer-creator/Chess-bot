// Turns a target rating into engine settings and a human-like move chooser.
import { styleScore, planScore } from './styles.js';

function interp(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    const [x0, y0] = table[i - 1];
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return table[table.length - 1][1];
}

export function strengthParams(rating) {
  const R = Math.max(250, Math.min(2900, rating));
  return {
    rating: R,
    // "temperature" in centipawns: how much worse a move can be and still get picked
    T: interp([[250, 320], [600, 210], [1000, 120], [1400, 65], [1800, 32], [2200, 14], [2600, 5], [2900, 2]], R),
    // Never pick a move that loses more than this (except the random "slip")
    maxLoss: interp([[250, 2500], [600, 900], [1000, 380], [1400, 200], [1800, 110], [2200, 60], [2600, 25], [2900, 10]], R),
    depth: Math.round(interp([[250, 3], [700, 5], [1100, 7], [1500, 9], [1900, 11], [2300, 14], [2900, 18]], R)),
    movetime: Math.round(interp([[250, 150], [1200, 500], [2000, 1200], [2900, 2500]], R)),
    multipv: R < 1800 ? 8 : 6,
    slipChance: interp([[250, 0.18], [600, 0.08], [1000, 0.02], [1300, 0]], R),
    styleStrength: interp([[250, 1.3], [1500, 1.0], [2900, 0.55]], R),
    bookPlies: Math.round(interp([[250, 2], [1000, 6], [1800, 12], [2600, 20]], R)),
  };
}

/**
 * Score every candidate (engine line + features) and return them with weights.
 * cands: [{ uci, cp (mover's view), features }], sorted best first.
 */
export function scoreCandidates(cands, params, weights, planId) {
  const best = cands[0].cp;
  return cands.map((c, i) => {
    const loss = Math.max(0, best - c.cp);
    const style = styleScore(c.features, weights);
    const plan = planScore(c.features, planId);
    const bonus = params.styleStrength * Math.max(-150, Math.min(120, style + plan));
    const allowed = i === 0 || loss <= params.maxLoss;
    const eff = loss - bonus;
    const weight = allowed ? Math.exp(-Math.max(-160, eff) / params.T) : 0;
    return { ...c, loss, style, plan, bonus, allowed, weight };
  });
}

export function sampleIndex(scored, rng = Math.random) {
  const total = scored.reduce((a, s) => a + s.weight, 0);
  if (!(total > 0)) return 0;
  let r = rng() * total;
  for (let i = 0; i < scored.length; i++) {
    r -= scored[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}

/** Rough rating from average move accuracy (%) — used to adapt to the player. */
export function ratingFromAccuracy(acc) {
  return Math.round(interp([[35, 250], [50, 450], [60, 750], [70, 1100], [78, 1400], [84, 1700], [88, 1950], [92, 2250], [95, 2550], [98, 2850]], acc));
}
