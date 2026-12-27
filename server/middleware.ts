import type { IncomingMessage, ServerResponse } from "node:http";
import { intentConfig, runIntent, runIntentStream } from "./intent";
import type { IntentRequest } from "../src/llm/types";

/** Connect-style middleware for Vite's dev/preview servers: POST /api/intent, GET /api/intent (status). */
export function intentMiddleware(getEnv: () => Record<string, string | undefined>) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith("/api/intent")) return next();
    const env = getEnv(); // re-read each request, so editing .env.local needs no restart
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    const query = new URL(req.url, "http://localhost").searchParams;
    if (req.method === "GET") {
      const { configured, model, providers } = intentConfig(env);
      // ?warm=1: make one tiny request now so the connection and prompt prefix are warm for the first real one
      if (query.has("warm") && configured) void runIntent({ text: "undo", canvas: ["selected: none"] }, env);
      return send(200, { configured, model, providers });
    }
    if (req.method !== "POST") return send(405, { ok: false, code: "bad_request", error: "Use POST." });
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 20_000_000) return send(413, { ok: false, code: "bad_request", error: "Request too large." });
    }
    let body: IntentRequest;
    try {
      body = JSON.parse(raw);
    } catch {
      return send(400, { ok: false, code: "bad_request", error: "Invalid JSON." });
    }
    if (query.has("stream")) {
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      await runIntentStream(body, env, (line) => res.write(`${JSON.stringify(line)}\n`), abort.signal);
      return void res.end();
    }
    const out = await runIntent(body, env);
    send(out.ok ? 200 : out.code === "not_configured" ? 503 : out.code === "bad_request" ? 400 : 502, out);
  };
}
