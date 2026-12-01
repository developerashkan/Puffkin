/**
 * Local LLM via Ollama (http://127.0.0.1:11434). Nothing leaves the machine.
 * Picks the lightest chat model available (e.g. a 2B Q4 Qwen) unless one is set in the URL
 * (?llm=<model name>). Speech models listed in Ollama (whisper…) are skipped: Ollama can't
 * transcribe audio, so speech-to-text runs in the browser instead.
 */
export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string }

export class Ollama {
  base = 'http://127.0.0.1:11434';
  model: string | null = null;
  status: 'unknown' | 'ok' | 'offline' | 'no-model' = 'unknown';
  models: { name: string; size: number }[] = [];
  private busy = 0;
  lastError = '';

  async detect(preferred?: string | null): Promise<boolean> {
    try {
      const r = await fetch(`${this.base}/api/tags`, { signal: AbortSignal.timeout(2500) });
      const j = await r.json();
      this.models = (j.models ?? []).map((m: { name: string; size: number }) => ({ name: m.name, size: m.size }));
      const chat = this.models.filter((m) => !/whisper|embed|clip|bge|nomic|minilm/i.test(m.name));
      if (!chat.length) { this.status = 'no-model'; return false; }
      const pick = (preferred ? chat.find((m) => m.name === preferred) : undefined)
        ?? chat.find((m) => /\b2b\b|[-_.:]2b/i.test(m.name) && /q4/i.test(m.name))
        ?? [...chat].sort((a, b) => a.size - b.size)[0];
      const changed = this.model !== pick.name;
      this.model = pick.name;
      this.status = 'ok';
      // load the model into memory now, so the first reply doesn't wait seconds for it
      if (changed) void fetch(`${this.base}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: this.model, prompt: '', keep_alive: '30m' }) }).catch(() => {});
      return true;
    } catch (e) {
      this.lastError = `can't reach Ollama at ${this.base} (${String((e as Error)?.message ?? e).slice(0, 60)})`;
      this.status = 'offline';
      return false;
    }
  }

  get available() { return this.status === 'ok' && !!this.model; }
  /** How many requests are in flight (the society throttles itself on this). */
  get inFlight() { return this.busy; }

  async chat(messages: ChatMsg[], maxTokens = 50, temperature = 0.9): Promise<string | null> {
    if (!this.available) return null;
    this.busy++;
    try {
      const r = await fetch(`${this.base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.model, messages, stream: false, think: false, keep_alive: '30m',
          // a small context window keeps prompt processing quick on a laptop
          options: { temperature, top_p: 0.92, num_predict: maxTokens, repeat_penalty: 1.15, num_ctx: 2048 },
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (!r.ok) { this.lastError = `Ollama ${r.status}: ${(await r.text()).slice(0, 120)}`; return null; }
      const j = await r.json();
      return cleanLine(j.message?.content ?? '');
    } catch (e) {
      this.lastError = String((e as Error)?.message ?? e).slice(0, 120);
      return null;
    } finally {
      this.busy--;
    }
  }
}

/** One short spoken line: no reasoning blocks, no stage directions, no emojis, no name prefixes. */
export function cleanLine(s: string): string {
  let t = s.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<\/?think>/gi, '');
  t = t.replace(/\*[^*]*\*/g, '').replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '');
  t = t.replace(/^[\s"'“”«»]*([A-Za-z؀-ۿ ]{1,20}):\s*/, '');
  t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  t = t.replace(/\s+/g, ' ').trim().replace(/^["'“”«»]+|["'“”«»]+$/g, '');
  // keep it to one or two short sentences
  const parts = t.split(/(?<=[.!?؟。])\s+/);
  t = parts.slice(0, 2).join(' ');
  if (t.length > 160) t = t.slice(0, 157).replace(/\s+\S*$/, '') + '…';
  return t;
}
