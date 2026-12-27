import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collect, hedged, providersFromEnv, type Provider, type StreamRequest } from "./providers";

const req: StreamRequest = { system: "s", turns: [{ role: "user", text: "hi" }], maxTokens: 50, thinking: "minimal" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake provider: says `words` one by one, starting after `startMs`, or fails after `startMs`. */
const fake = (id: string, o: { startMs: number; words?: string[]; fail?: string; log?: string[] }): Provider => ({
  id,
  label: id,
  async *stream({ signal }) {
    o.log?.push(`${id}:start`);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, o.startMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(t);
        o.log?.push(`${id}:aborted`);
        reject(new Error("aborted"));
      });
    });
    if (o.fail) throw new Error(o.fail);
    for (const w of o.words ?? []) yield w;
  },
});

describe("hedged", () => {
  it("uses the first provider when it answers in time and never starts the second", async () => {
    const log: string[] = [];
    const out = await collect(hedged([fake("a", { startMs: 10, words: ["x", "y"], log }), fake("b", { startMs: 10, words: ["z"], log })], req, 200));
    expect(out).toBe("xy");
    expect(log).not.toContain("b:start");
  });
  it("starts the second after the hedge delay and keeps whichever speaks first", async () => {
    const log: string[] = [];
    let winner = "";
    const out = await collect(
      hedged([fake("slow", { startMs: 400, words: ["slow"], log }), fake("fast", { startMs: 20, words: ["fast", "!"], log })], req, 60, (p) => (winner = p.id)),
    );
    expect(out).toBe("fast!");
    expect(winner).toBe("fast");
    await sleep(10);
    expect(log).toContain("slow:aborted"); // the loser is cancelled
  });
  it("goes straight to the second provider when the first fails (no waiting for the hedge timer)", async () => {
    const t0 = Date.now();
    const out = await collect(hedged([fake("bad", { startMs: 5, fail: "503 high demand" }), fake("ok", { startMs: 5, words: ["fine"] })], req, 5000));
    expect(out).toBe("fine");
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("throws when every provider fails", async () => {
    await expect(collect(hedged([fake("a", { startMs: 1, fail: "boom a" }), fake("b", { startMs: 1, fail: "boom b" })], req, 50))).rejects.toThrow(/boom b/);
  });
  it("throws a clear error with no providers", async () => {
    await expect(collect(hedged([], req, 50))).rejects.toThrow(/No AI model is configured/);
  });
});

describe("providersFromEnv", () => {
  it("lists nothing when nothing is configured", () => {
    expect(providersFromEnv({})).toEqual([]);
  });
  it("puts the OpenAI-compatible host first by default, Gemini second", () => {
    const p = providersFromEnv({ GEMINI_API_KEY: "g", LLM_BASE_URL: "https://api.groq.com/openai/v1/", LLM_API_KEY: "k", LLM_MODEL: "llama-3.3-70b-versatile" });
    expect(p.map((x) => x.id)).toEqual(["compat", "gemini"]);
    expect(p[0].label).toBe("groq · llama-3.3-70b-versatile");
  });
  it("INTENT_PROVIDERS sets the order", () => {
    const p = providersFromEnv({ GEMINI_API_KEY: "g", LLM_BASE_URL: "https://h.example/v1", LLM_API_KEY: "k", LLM_MODEL: "m", INTENT_PROVIDERS: "gemini,compat" });
    expect(p.map((x) => x.id)).toEqual(["gemini", "compat"]);
  });
  it("needs all three LLM_* settings", () => {
    expect(providersFromEnv({ LLM_BASE_URL: "https://h.example/v1", LLM_API_KEY: "k" })).toEqual([]);
  });
});

describe("OpenAI-compatible provider", () => {
  let server: http.Server;
  let base = "";
  let lastBody: { model?: string; messages?: Array<{ role: string; content: string }>; stream?: boolean; temperature?: number; reasoning_effort?: string } = {};
  let lastAuth = "";
  beforeAll(async () => {
    server = http.createServer((rq, rs) => {
      let body = "";
      rq.on("data", (c) => (body += c));
      rq.on("end", () => {
        lastAuth = String(rq.headers.authorization);
        if (rq.url?.includes("/fail/")) return rs.writeHead(429).end("rate limited");
        lastBody = JSON.parse(body);
        rs.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (o: unknown) => rs.write(`data: ${JSON.stringify(o)}\n\n`);
        send({ choices: [{ delta: { role: "assistant" } }] });
        send({ choices: [{ delta: { content: '+ "Cac' } }] });
        rs.write(": keep-alive\n\n");
        send({ choices: [{ delta: { content: 'he"' } }] });
        rs.write("data: [DONE]\n\n");
        rs.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => void server.close());

  it("sends the prompt in the OpenAI chat format and streams the words back", async () => {
    const [p] = providersFromEnv({ LLM_BASE_URL: base, LLM_API_KEY: "secret", LLM_MODEL: "tiny", LLM_NAME: "fake", LLM_EXTRA_BODY: '{"reasoning_effort":"low"}' });
    const out = await collect(p.stream({ ...req, turns: [{ role: "user", text: "a" }, { role: "model", text: "b" }, { role: "user", text: "c" }] }));
    expect(out).toBe('+ "Cache"');
    expect(lastAuth).toBe("Bearer secret");
    expect(lastBody.model).toBe("tiny");
    expect(lastBody.stream).toBe(true);
    expect(lastBody.temperature).toBe(0);
    expect(lastBody.reasoning_effort).toBe("low");
    expect(lastBody.messages!.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });
  it("turns an HTTP error into an error that the retry logic recognises", async () => {
    const [p] = providersFromEnv({ LLM_BASE_URL: base.replace("/v1", "/fail"), LLM_API_KEY: "k", LLM_MODEL: "m" });
    await expect(collect(p.stream(req))).rejects.toThrow(/429/);
  });
});
