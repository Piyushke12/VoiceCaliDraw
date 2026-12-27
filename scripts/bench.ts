// Scores each configured model on speed and accuracy for the drawing prompt.
//   npm run bench                  every configured provider (from .env.local), full set
//   npm run bench -- --only gemini --limit 8 --gap 600
// It makes one real request per case per provider, so keep --limit small on rate-limited keys.
import { readFileSync } from "node:fs";
import { compileDsl } from "../src/dsl/dsl";
import { intentTurns, SYSTEM_PROMPT } from "../server/intent";
import { providersFromEnv } from "../server/providers";
import { GOLD } from "./gold";

const env: Record<string, string | undefined> = { ...process.env };
try {
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env.local: rely on the environment */
}
const arg = (name: string, d?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const only = arg("only");
const limit = Number(arg("limit", String(GOLD.length)));
const gap = Number(arg("gap", "400"));

/** The same meaning, whichever way it was written: compiled, canonical JSON, one entry per statement. */
const canon = (dsl: string) => {
  const { commands } = compileDsl(dsl);
  return commands.map((c) => JSON.stringify(Object.fromEntries(Object.entries(c).sort())));
};
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : NaN);

const providers = providersFromEnv(env).filter((p) => !only || p.id === only || p.label.includes(only));
if (!providers.length) {
  console.error("No provider configured (or none matches --only). Set GEMINI_API_KEY or LLM_BASE_URL/LLM_API_KEY/LLM_MODEL in .env.local.");
  process.exit(1);
}

for (const p of providers) {
  const first: number[] = [];
  const total: number[] = [];
  let right = 0;
  let errors = 0;
  const misses: string[] = [];
  const cases = GOLD.slice(0, limit);
  for (const g of cases) {
    const t0 = performance.now();
    let ttft = NaN;
    let out = "";
    try {
      for await (const t of p.stream({ system: SYSTEM_PROMPT, turns: intentTurns(g.canvas, g.said), maxTokens: 512, thinking: "minimal", signal: AbortSignal.timeout(20_000) })) {
        if (Number.isNaN(ttft)) ttft = performance.now() - t0;
        out += t;
      }
    } catch (e) {
      errors++;
      misses.push(`  ! ${g.said}  →  ${String((e as Error).message).slice(0, 80)}`);
      await new Promise((r) => setTimeout(r, gap));
      continue;
    }
    const ms = performance.now() - t0;
    if (!Number.isNaN(ttft)) first.push(ttft);
    total.push(ms);
    const got = canon(out.replace(/```[a-z]*/gi, "").replace(/^none$/im, ""));
    const want = canon(g.dsl);
    const ok = got.length === want.length && got.every((x, i) => x === want[i]);
    if (ok) right++;
    else misses.push(`  ✗ ${g.said}\n      want ${g.dsl.replace(/\n/g, " ⏎ ") || "none"}\n      got  ${out.trim().replace(/\n/g, " ⏎ ") || "none"}`);
    await new Promise((r) => setTimeout(r, gap));
  }
  console.log(`\n${p.label}`);
  console.log(`  accuracy ${right}/${cases.length - errors} (${Math.round((100 * right) / Math.max(1, cases.length - errors))}%)${errors ? `, ${errors} errors` : ""}`);
  console.log(`  first word  p50 ${Math.round(pct(first, 0.5))} ms   p95 ${Math.round(pct(first, 0.95))} ms`);
  console.log(`  whole answer p50 ${Math.round(pct(total, 0.5))} ms   p95 ${Math.round(pct(total, 0.95))} ms`);
  for (const m of misses) console.log(m);
}
