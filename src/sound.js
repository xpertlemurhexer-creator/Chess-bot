// Tiny synthesized sounds (no audio files needed).
let ctx = null;
function tone(freq, dur, type = 'sine', gain = 0.15, delay = 0) {
  try {
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur);
  } catch {}
}
export const sound = {
  enabled: true,
  move(m) {
    if (!this.enabled) return;
    if (m.san.includes('+')) { tone(660, 0.09, 'triangle', 0.18); tone(880, 0.12, 'triangle', 0.14, 0.08); }
    else if (m.captured) { tone(180, 0.12, 'square', 0.08); tone(120, 0.1, 'sine', 0.2, 0.02); }
    else tone(320, 0.07, 'sine', 0.22);
  },
  chat() { if (this.enabled) tone(1200, 0.05, 'sine', 0.05); },
  end() { if (this.enabled) { tone(523, 0.15, 'triangle', 0.15); tone(659, 0.15, 'triangle', 0.15, 0.15); tone(784, 0.3, 'triangle', 0.15, 0.3); } },
};
