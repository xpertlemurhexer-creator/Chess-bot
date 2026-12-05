// In-browser language model (WebLLM + WebGPU). Nothing leaves the user's computer.
export const MODELS = [
  { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 1.5B — fast, ~1 GB download (recommended)', vram: 1.6 },
  { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 3B — smarter, ~2 GB download', vram: 2.5 },
  { id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', label: 'Llama 3.2 3B — chatty, ~2 GB download', vram: 2.3 },
  { id: 'Qwen3-4B-q4f16_1-MLC', label: 'Qwen 3 4B — best small reasoner, ~2.5 GB', vram: 3.4 },
  { id: 'Phi-3.5-mini-instruct-q4f16_1-MLC', label: 'Phi 3.5 mini — good explainer, ~2.3 GB', vram: 3.7 },
  { id: 'Llama-3.1-8B-Instruct-q4f16_1-MLC', label: 'Llama 3.1 8B — strongest, needs a good GPU (~5 GB)', vram: 5.0 },
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 0.5B — tiny, for weak laptops (~400 MB)', vram: 0.9 },
];

const PRIORITY = { strategist: 3, chat: 2, explain: 1 };

class LLM {
  constructor() {
    this.engine = null;
    this.modelId = null;
    this.status = 'off'; // off | loading | ready | error | unsupported
    this.progress = 0;
    this.progressText = '';
    this.listeners = new Set();
    this.queue = [];
    this.running = null;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { for (const fn of this.listeners) fn(this); }

  get ready() { return this.status === 'ready' && !(this.provider === 'claude' && Date.now() < this.cooldownUntil); }

  /** Use Claude (claude.ai page capability) instead of a local model. */
  attachClaude(sample) {
    this.sample = sample;
    this.provider = 'claude';
    this.modelId = 'Claude';
    this.cooldownUntil = 0;
    this.status = 'ready';
    this.progress = 1;
    this.progressText = 'Connected to Claude';
    this._emit();
  }

  async _runClaude(job) {
    // Claude's page API takes user/assistant turns only: fold the system prompt into the first user turn.
    const sys = job.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const turns = job.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
    if (sys && turns.length) turns[0] = { role: 'user', content: `${sys}\n\n${turns[0].content}` };
    if (job.json) turns[turns.length - 1].content += '\n\nRespond with only the JSON object, no other text.';
    try {
      const res = await this.sample(turns, {
        modelTier: job.kind === 'explain' ? 'default' : 'quick',
        cache: false,
        onText: job.onToken ? ({ text }) => { if (text && text !== 'Thinking...') job.onToken(text); } : undefined,
      });
      return (res?.text || '').trim();
    } catch (e) {
      if (e?.code === 'rate_limited') this.cooldownUntil = Date.now() + 60000;
      if (e?.code === 'not_granted') { this.status = 'off'; this.provider = null; this._emit(); }
      throw e;
    }
  }

  async supported() {
    if (!('gpu' in navigator)) return false;
    try { return !!(await navigator.gpu.requestAdapter()); } catch { return false; }
  }

  async load(modelId) {
    if (this.status === 'loading' || this.provider === 'claude') return;
    if (!(await this.supported())) {
      this.status = 'unsupported';
      this.progressText = 'This browser has no WebGPU. Try a recent Chrome or Edge on desktop — the built-in rule-based coach is used meanwhile.';
      this._emit();
      return;
    }
    this.status = 'loading';
    this.progress = 0;
    this.progressText = 'Loading AI library…';
    this._emit();
    try {
      const webllm = await import('@mlc-ai/web-llm');
      const report = (r) => { this.progress = r.progress || 0; this.progressText = r.text || ''; this._emit(); };
      if (this.engine && this.modelId !== modelId) {
        await this.engine.reload(modelId);
      } else if (!this.engine) {
        const worker = new Worker(new URL('./llm-worker.js', import.meta.url), { type: 'module' });
        this.engine = await webllm.CreateWebWorkerMLCEngine(worker, modelId, { initProgressCallback: report });
      }
      this.modelId = modelId;
      this.status = 'ready';
      this.progress = 1;
      this.progressText = 'Ready';
      this._emit();
    } catch (e) {
      console.error(e);
      this.status = 'error';
      this.progressText = 'Could not load the model: ' + (e?.message || e);
      this._emit();
    }
  }

  async isCached(modelId) {
    try { const w = await import('@mlc-ai/web-llm'); return await w.hasModelInCache(modelId); } catch { return false; }
  }

  async unload() {
    if (this.engine) { try { await this.engine.unload(); } catch {} }
    this.engine = null; this.modelId = null; this.status = 'off'; this._emit();
  }

  /** Queue a chat completion. kind decides priority; higher priority interrupts lower. */
  complete(kind, messages, { maxTokens = 250, temperature = 0.7, json = false, onToken } = {}) {
    if (!this.ready) return Promise.reject(new Error('LLM not ready'));
    if (this.provider === 'claude') return this._runClaude({ kind, messages, maxTokens, temperature, json, onToken });
    return new Promise((resolve, reject) => {
      const job = { kind, prio: PRIORITY[kind] || 1, messages, maxTokens, temperature, json, onToken, resolve, reject };
      this.queue.push(job);
      this.queue.sort((a, b) => b.prio - a.prio);
      if (this.running && this.running.prio < job.prio) {
        try { this.engine.interruptGenerate(); } catch {}
      }
      this._pump();
    });
  }

  async _pump() {
    if (this.running || !this.queue.length) return;
    const job = (this.running = this.queue.shift());
    try {
      job.resolve(await this._run(job));
    } catch (e) {
      job.reject(e);
    } finally {
      this.running = null;
      this._pump();
    }
  }

  async _run(job) {
    const isQwen3 = /^Qwen3/.test(this.modelId);
    const req = {
      messages: job.messages,
      max_tokens: job.maxTokens,
      temperature: job.temperature,
      stream: true,
    };
    if (isQwen3) req.extra_body = { enable_thinking: false };
    if (job.json) req.response_format = { type: 'json_object' };
    let text = '';
    try {
      await this.engine.resetChat();
      const stream = await this.engine.chat.completions.create(req);
      for await (const chunk of stream) {
        const d = chunk.choices?.[0]?.delta?.content || '';
        if (d) { text += d; job.onToken?.(stripThink(text)); }
      }
    } catch (e) {
      // JSON mode isn't supported by every model build: retry once without it
      if (job.json && !text) { job.json = false; return this._run(job); }
      if (!text) throw e;
    }
    return stripThink(text);
  }
}

function stripThink(t) {
  return t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
}

export function extractJSON(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

export const llm = new LLM();
