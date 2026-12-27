// Model providers: anything that can stream text for a prompt. The app asks for "an answer"; which model gives it
// (Gemini, a fast open-model host such as Groq or Cerebras, a local server) is configuration, not code.
//
//   .env.local
//     GEMINI_API_KEY=…            GEMINI_MODEL=…                      (optional model override)
//     LLM_BASE_URL=https://…/v1   LLM_API_KEY=…   LLM_MODEL=…        any OpenAI-compatible endpoint
//     LLM_NAME=groq               a short label shown in the app      (optional)
//     LLM_EXTRA_BODY={"reasoning_effort":"low"}                       extra JSON merged into each request (optional)
//     INTENT_PROVIDERS=compat,gemini   order to try; default: compat first when configured, then gemini
//     INTENT_HEDGE_MS=800         start the next provider if the first has not produced a word by then
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { DEFAULT_GEMINI_MODEL } from "../src/llm/types";

export interface Turn {
  role: "user" | "model";
  text: string;
}

export interface StreamRequest {
  system: string;
  turns: Turn[];
  maxTokens: number;
  /** How much the model may think first: drawing commands want none, discussion a little. */
  thinking: "minimal" | "low";
  signal?: AbortSignal;
}

export interface Provider {
  /** "gemini" | "compat" */
  id: string;
  /** Shown in the app, e.g. "gemini-3.5-flash-lite" or "groq · llama-3.3-70b". */
  label: string;
  stream(req: StreamRequest): AsyncGenerator<string>;
}

// ───────────────────────────── Gemini ─────────────────────────────

let gemini: { key: string; client: GoogleGenAI } | null = null;

function geminiProvider(key: string, model: string): Provider {
  if (!gemini || gemini.key !== key) gemini = { key, client: new GoogleGenAI({ apiKey: key }) };
  const client = gemini.client;
  return {
    id: "gemini",
    label: model,
    async *stream(req) {
      const contents = req.turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] }));
      const level = req.thinking === "low" ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
      const open = (withThinking: boolean) =>
        client.models.generateContentStream({
          model,
          contents,
          config: { systemInstruction: req.system, maxOutputTokens: req.maxTokens, abortSignal: req.signal, ...(withThinking ? { thinkingConfig: { thinkingLevel: level } } : {}) },
        });
      let stream;
      try {
        stream = await open(true);
      } catch (e) {
        // Some models reject the thinking setting: ask again without it.
        if (/thinking/i.test(String((e as Error)?.message))) stream = await open(false);
        else throw e;
      }
      for await (const chunk of stream) {
        const t = chunk.text ?? "";
        if (t) yield t;
      }
    },
  };
}

// ───────────────────────── OpenAI-compatible ─────────────────────────

interface CompatConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  name: string;
  extra: Record<string, unknown>;
}

function compatProvider(cfg: CompatConfig): Provider {
  return {
    id: "compat",
    label: `${cfg.name} · ${cfg.model}`,
    async *stream(req) {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          stream: true,
          temperature: 0,
          max_tokens: req.maxTokens,
          messages: [{ role: "system", content: req.system }, ...req.turns.map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.text }))],
          ...cfg.extra,
        }),
        signal: req.signal,
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
      if (!res.body) throw new Error("The model host sent no body.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const delta = (JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta) yield delta;
          } catch {
            /* a keep-alive or a partial line */
          }
        }
      }
    },
  };
}

// ───────────────────────────── configuration ─────────────────────────────

type Env = Record<string, string | undefined>;

export function geminiModel(env: Env): string {
  return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

/** Every provider that is configured, in the order they should be tried. */
export function providersFromEnv(env: Env): Provider[] {
  const all: Provider[] = [];
  const gKey = env.GEMINI_API_KEY?.trim();
  const base = env.LLM_BASE_URL?.trim().replace(/\/+$/, "");
  const key = env.LLM_API_KEY?.trim();
  const model = env.LLM_MODEL?.trim();
  const byId: Record<string, Provider | undefined> = {};
  if (base && key && model) {
    let extra: Record<string, unknown> = {};
    try {
      if (env.LLM_EXTRA_BODY?.trim()) extra = JSON.parse(env.LLM_EXTRA_BODY);
    } catch {
      console.warn("[providers] LLM_EXTRA_BODY is not valid JSON; ignored.");
    }
    byId.compat = compatProvider({ baseUrl: base, apiKey: key, model, name: env.LLM_NAME?.trim() || new URL(base).hostname.replace(/^api\./, "").split(".")[0], extra });
  }
  if (gKey) byId.gemini = geminiProvider(gKey, geminiModel(env));
  const order = (env.INTENT_PROVIDERS?.split(",").map((s) => s.trim()).filter(Boolean) ?? ["compat", "gemini"]).filter((id) => byId[id]);
  for (const id of order) all.push(byId[id]!);
  for (const id of Object.keys(byId)) if (!all.includes(byId[id]!)) all.push(byId[id]!);
  return all;
}

export const NOT_CONFIGURED = "No AI model is configured. Add GEMINI_API_KEY, or LLM_BASE_URL + LLM_API_KEY + LLM_MODEL, to .env.local.";

export function hedgeMs(env: Env): number {
  const n = Number(env.INTENT_HEDGE_MS);
  return Number.isFinite(n) && n >= 0 ? n : 800;
}

// ───────────────────────────── hedging ─────────────────────────────

/**
 * Asks the first provider; if it has not produced a single word within `hedgeAfterMs` (or it failed), asks the next one
 * as well, and keeps whichever speaks first. The loser is cancelled. A slow answer then costs one extra request instead of a
 * second or two of waiting.
 */
export async function* hedged(providers: Provider[], req: StreamRequest, hedgeAfterMs: number, onWinner?: (p: Provider) => void): AsyncGenerator<string> {
  if (!providers.length) throw new Error(NOT_CONFIGURED);
  const ctls = providers.map(() => new AbortController());
  const link = (i: number) => (req.signal ? AbortSignal.any([req.signal, ctls[i].signal]) : ctls[i].signal);
  type First = { i: number; it: AsyncGenerator<string>; r?: IteratorResult<string>; err?: unknown };
  const live = new Map<number, Promise<First>>();
  let next = 0;
  let lastError: unknown;
  const start = (i: number) => {
    const it = providers[i].stream({ ...req, signal: link(i) });
    live.set(
      i,
      it.next().then(
        (r): First => ({ i, it, r }),
        (err): First => ({ i, it, err }),
      ),
    );
  };
  start(next++);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () =>
    new Promise<"hedge">((resolve) => {
      timer = setTimeout(() => resolve("hedge"), hedgeAfterMs);
    });
  try {
    for (;;) {
      const waiting: Array<Promise<First | "hedge">> = [...live.values()];
      if (next < providers.length) waiting.push(tick());
      const got = await Promise.race(waiting);
      clearTimeout(timer);
      if (got === "hedge") {
        start(next++);
        continue;
      }
      live.delete(got.i);
      if (got.err !== undefined) {
        lastError = got.err;
        if (req.signal?.aborted) throw got.err;
        if (next < providers.length) start(next++); // it failed: no reason to wait for the hedge timer
        else if (!live.size) throw lastError;
        continue;
      }
      // A winner (its first chunk, or an empty answer): cancel the others and stream the rest of its answer.
      ctls.forEach((c, i) => i !== got.i && c.abort());
      onWinner?.(providers[got.i]);
      if (got.r!.done) return;
      yield got.r!.value;
      for (;;) {
        const r = await got.it.next();
        if (r.done) return;
        yield r.value;
      }
    }
  } finally {
    clearTimeout(timer);
    ctls.forEach((c) => c.abort());
  }
}

/** Reads a whole answer. */
export async function collect(gen: AsyncGenerator<string>): Promise<string> {
  let out = "";
  for await (const t of gen) out += t;
  return out;
}
