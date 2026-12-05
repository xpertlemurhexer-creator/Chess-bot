// Player profile, adaptive rating and saved custom bots (all in localStorage).
import { ratingFromAccuracy } from './strength.js';

const KEY = 'kibitz.profile.v1';
const BOTS_KEY = 'kibitz.bots.v1';
const SETTINGS_KEY = 'kibitz.settings.v1';

export function loadProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    if (p && typeof p.rating === 'number') return p;
  } catch {}
  return { rating: null, games: [], created: Date.now() };
}

export function saveProfile(p) { localStorage.setItem(KEY, JSON.stringify(p)); }

export function setStartingRating(p, r) { p.rating = r; saveProfile(p); }

/**
 * Update after a game. score: 1 win, 0.5 draw, 0 loss (player's view).
 * Blends an Elo update with a performance estimate from move accuracy.
 */
export function recordGame(p, { score, botRating, accuracy, moves, botName }) {
  const r = p.rating ?? 800;
  const n = p.games.length;
  const expected = 1 / (1 + Math.pow(10, (botRating - r) / 400));
  const K = n < 5 ? 60 : n < 15 ? 36 : 24;
  let next = r + K * (score - expected);
  let perf = null;
  if (moves >= 8 && accuracy != null) {
    perf = ratingFromAccuracy(accuracy);
    const w = n < 5 ? 0.35 : 0.2;
    next = (1 - w) * next + w * perf;
  }
  // Never gain rating for a loss or lose rating for a win
  if (score === 0) next = Math.min(next, r);
  if (score === 1) next = Math.max(next, r + 1);
  next = Math.round(Math.max(100, Math.min(3000, next)));
  p.games.unshift({ date: Date.now(), score, botRating: Math.round(botRating), accuracy, moves, botName, before: r, after: next, perf });
  p.games = p.games.slice(0, 200);
  p.rating = next;
  saveProfile(p);
  return { before: r, after: next, perf };
}

export function loadBots() {
  try { return JSON.parse(localStorage.getItem(BOTS_KEY)) || []; } catch { return []; }
}
export function saveBots(bots) { localStorage.setItem(BOTS_KEY, JSON.stringify(bots)); }

export const DEFAULT_SETTINGS = {
  model: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
  autoLoadModel: false,
  useLLMStrategist: true,
  useLLMExplain: true,
  useLLMChat: true,
  showDialogue: 'after', // live | after | never
  speed: 'natural', // instant | fast | natural | slow
  challenge: 0, // rating offset for adaptive bots
  adaptInGame: true,
  showEvalBar: false,
  sound: true,
  boardTheme: 'brown',
};

export function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}) }; } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
