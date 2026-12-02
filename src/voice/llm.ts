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

  /** Persian needs the bigger model to be fluent; English is fine on the lightest. */
  lang: 'en' | 'fa' = 'en';

  async detect(preferred?: string | null): Promise<boolean> {
    try {
      const r = await fetch(`${this.base}/api/tags`, { signal: AbortSignal.timeout(2500) });
      const j = await r.json();
      this.models = (j.models ?? []).map((m: { name: string; size: number }) => ({ name: m.name, size: m.size }));
      const chat = this.models.filter((m) => !/whisper|embed|clip|bge|nomic|minilm/i.test(m.name));
      if (!chat.length) { this.status = 'no-model'; return false; }
      const pick = (preferred ? chat.find((m) => m.name === preferred) : undefined)
        ?? (this.lang === 'fa' ? chat.filter((m) => /[-_.:]4b/i.test(m.name) && m.size < 4.5e9).sort((a, b) => a.size - b.size)[0] : undefined)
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

  private body(messages: ChatMsg[], maxTokens: number, temperature: number, extra: Record<string, unknown>) {
    return JSON.stringify({
      model: this.model, messages, think: false, keep_alive: '30m',
      options: { temperature, top_p: 0.95, num_predict: maxTokens, repeat_penalty: 1.1, num_ctx: 4096 }, ...extra,
    });
  }

  private async post(body: string) {
    const r = await fetch(`${this.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(40000) });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 120)}`);
    return r;
  }

  /** An answer, sentence by sentence as it is written (so speech can start at once). */
  async *stream(messages: ChatMsg[], maxTokens = 160, temperature = 0.95): AsyncGenerator<string> {
    if (!this.available) return;
    this.busy++;
    this.lastError = '';
    try {
      const r = await this.post(this.body(messages, maxTokens, temperature, { stream: true }));
      const rd = r.body!.getReader(), dec = new TextDecoder();
      let buf = '', text = '', sent = 0;
      for (;;) {
        const { done, value } = await rd.read();
        buf += done ? '\n' : dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (line) { try { text += JSON.parse(line).message?.content ?? ''; } catch { /* partial */ } }
        }
        if (/<think>/i.test(text) && !/<\/think>/i.test(text) && !done) continue;
        const parts = splitSentences(tidy(text));
        // the last piece may still be growing
        const ready = done ? parts.length : parts.length - 1;
        for (; sent < ready; sent++) if (parts[sent]) yield parts[sent];
        if (done) break;
      }
    } catch (e) {
      this.lastError = String((e as Error)?.message ?? e).slice(0, 120);
    } finally {
      this.busy--;
    }
  }

  /** A decision as JSON following `schema` (Ollama structured output). */
  async json<T>(messages: ChatMsg[], schema: Record<string, unknown>, maxTokens = 260, temperature = 1): Promise<T | null> {
    if (!this.available) return null;
    this.busy++;
    try {
      const r = await this.post(this.body(messages, maxTokens, temperature, { stream: false, format: schema }));
      const raw = String((await r.json()).message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '');
      return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as T;
    } catch (e) {
      this.lastError = String((e as Error)?.message ?? e).slice(0, 120);
      return null;
    } finally {
      this.busy--;
    }
  }
}

/** Spoken text only: no reasoning, stage directions, emojis, markdown or name prefixes. */
export function tidy(s: string): string {
  let t = s.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<\/?think>/gi, '');
  t = t.replace(/\*+([^*]*)\*+/g, '').replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/[#_`~]/g, '');
  t = t.replace(/^[\s"'“”«»]*([A-Za-z\u0600-\u06FF\u200c ]{1,20}):\s*/, '');
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');
  return t.replace(/\s+/g, ' ').trim().replace(/^["'“”«»]+|["'“”«»]+$/g, '');
}
export function splitSentences(t: string): string[] {
  return t.split(/(?<=[.!?؟…])\s+/).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
}
/** Is this really in the language it should be in? */
export function inLanguage(s: string, lang: 'en' | 'fa'): boolean {
  const fa = (s.match(/[\u0600-\u06FF]/g) ?? []).length, en = (s.match(/[A-Za-z]/g) ?? []).length;
  if (/[\u3040-\u30ff\u4e00-\u9fff\u0400-\u04ff]/.test(s)) return false; // small models drift into other scripts
  return lang === 'fa' ? fa > 0 && fa >= en * 3 : en > 0 && en >= fa * 3;
}
