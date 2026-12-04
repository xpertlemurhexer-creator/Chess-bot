// Thin promise-based wrapper around the Stockfish web worker (UCI protocol).
const MATE_CP = 100000;

export function mateToCp(mate) {
  return mate > 0 ? MATE_CP - mate * 100 : -MATE_CP - mate * 100;
}

export class Engine {
  constructor(url) {
    this.url = url;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.epoch = 0;
    this.ready = this._start();
  }

  async _start() {
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const l of [...this.listeners]) l(line);
    };
    this.worker.onerror = (e) => console.error('Stockfish worker error', e);
    this.send('uci');
    await this._waitFor((l) => l === 'uciok');
    this.send('setoption name Hash value 32');
    this.send('setoption name UCI_AnalyseMode value true');
    await this.isReady();
  }

  send(cmd) { this.worker.postMessage(cmd); }

  _waitFor(pred) {
    return new Promise((resolve) => {
      const fn = (line) => { if (pred(line)) { this.listeners.delete(fn); resolve(line); } };
      this.listeners.add(fn);
    });
  }

  isReady() { this.send('isready'); return this._waitFor((l) => l === 'readyok'); }

  /** Cancel anything queued or running (e.g. on new game). */
  cancelAll() {
    this.epoch++;
    this.send('stop');
  }

  /**
   * Analyse a position. Resolves with lines sorted best-first:
   * [{ uci, cp, mate, pv, depth }], scores from the side to move's point of view.
   */
  analyze(fen, { multipv = 1, depth = 12, movetime = 1500 } = {}) {
    const epoch = this.epoch;
    const job = this.queue.then(async () => {
      await this.ready;
      if (epoch !== this.epoch) return null;
      return this._analyze(fen, multipv, depth, movetime);
    });
    this.queue = job.catch(() => null);
    return job;
  }

  async _analyze(fen, multipv, depth, movetime) {
    await this.isReady();
    this.send(`setoption name MultiPV value ${multipv}`);
    this.send(`position fen ${fen}`);
    const lines = new Map();
    const done = new Promise((resolve) => {
      const fn = (line) => {
        if (line.startsWith('info') && line.includes(' pv ') && !line.includes('bound')) {
          const t = line.split(' ');
          const get = (k) => { const i = t.indexOf(k); return i >= 0 ? t[i + 1] : null; };
          const mpv = +(get('multipv') || 1);
          const d = +get('depth');
          const type = get('score');
          const raw = +t[t.indexOf('score') + 2];
          const pv = t.slice(t.indexOf('pv') + 1);
          const mate = type === 'mate' ? raw : null;
          const cp = type === 'mate' ? mateToCp(raw) : raw;
          lines.set(mpv, { uci: pv[0], cp, mate, pv, depth: d });
        } else if (line.startsWith('bestmove')) {
          this.listeners.delete(fn);
          resolve(line.split(' ')[1]);
        }
      };
      this.listeners.add(fn);
    });
    this.send(`go depth ${depth} movetime ${movetime}`);
    const best = await done;
    const out = [...lines.values()].filter((l) => l.uci).sort((a, b) => b.cp - a.cp);
    if (!out.length && best && best !== '(none)') out.push({ uci: best, cp: 0, mate: null, pv: [best], depth: 0 });
    return out;
  }
}
