// "Copy session": everything needed to debug a conversation with the app, as one pasteable Markdown document.
// Pure (all inputs are passed in) so it is unit-tested. Nothing is sent anywhere; the user pastes it where they want.
import { describeQuality, measureLayout, type QEl } from "../scene/quality";
import type { TraceEvent } from "../core/trace";

export interface ReportElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  text?: string;
  originalText?: string;
  containerId?: string | null;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
  opacity?: number;
  locked?: boolean;
  customData?: Record<string, unknown>;
}

export interface ReportInput {
  now: number;
  userAgent: string;
  viewport: string;
  /** Chat mode, always-listen, panel state… */
  settings: Record<string, unknown>;
  session: Record<string, unknown>;
  llm: { model: string | null; calls: number };
  /** Drawing / voice history: what was said and what came of it. */
  history: Array<{ at: number; said: string; result: string; ok: boolean; dsl?: string }>;
  chat: Array<{
    at: number;
    role: string;
    via?: string;
    status?: string;
    error?: string;
    text: string;
    proposal?: { state: string; dsl: string; note?: string; lines?: string[] };
  }>;
  /** What the language model is shown about the canvas. */
  canvasSummary: string[];
  elements: ReportElement[];
  /** Shape numbers ("#3") by element id. */
  handleOf: (id: string) => number | undefined;
  trace: readonly TraceEvent[];
}

const fence = (body: string, lang = "") => "```" + lang + "\n" + body.replace(/```/g, "ʼʼʼ") + "\n```";
const clock = (t: number) => new Date(t).toISOString().slice(11, 23);
const one = (s: unknown, max = 220) => {
  const t = typeof s === "string" ? s : JSON.stringify(s);
  return t.length > max ? t.slice(0, max) + "…" : t;
};

/** The canvas as plain lines: number, kind, label, box, container, arrow ends. Ghost (preview) shapes are marked. */
export function describeElements(input: Pick<ReportInput, "elements" | "handleOf">): string[] {
  const { elements, handleOf } = input;
  const live = elements.filter((e) => !e.isDeleted && !e.customData?.iconArt);
  const byId = new Map(live.map((e) => [e.id, e]));
  const labelOf = new Map<string, string>();
  for (const e of live) if (e.type === "text" && e.containerId) labelOf.set(e.containerId, e.originalText ?? e.text ?? "");
  const name = (id?: string | null) => {
    if (!id) return "?";
    const h = handleOf(id);
    const lab = labelOf.get(id) ?? (byId.get(id)?.type === "text" ? (byId.get(id)!.originalText ?? byId.get(id)!.text) : "");
    return h !== undefined ? `#${h}${lab ? ` “${lab}”` : ""}` : lab ? `“${lab}”` : id.slice(0, 6);
  };
  const lines: string[] = [];
  for (const e of live) {
    if (e.type === "text" && e.containerId) continue; // shown as its container's label
    const ghost = e.customData?.ghost ? "  [ghost preview]" : "";
    const box = `x=${Math.round(e.x)} y=${Math.round(e.y)} w=${Math.round(e.width)} h=${Math.round(e.height)}`;
    if (e.type === "arrow" || e.type === "line") {
      const lab = labelOf.get(e.id);
      lines.push(`${e.type} ${name(e.startBinding?.elementId)} -> ${name(e.endBinding?.elementId)}${lab ? `  label “${lab}”` : ""}  ${box}${ghost}`);
      continue;
    }
    const h = handleOf(e.id);
    const text = e.type === "text" ? (e.originalText ?? e.text ?? "") : labelOf.get(e.id) ?? "";
    lines.push(`${h !== undefined ? `#${h}` : "  "} ${e.type}${text ? ` “${text}”` : ""}  ${box}${e.containerId ? `  inside ${name(e.containerId)}` : ""}${ghost}`);
  }
  return lines;
}

/**
 * A replay fixture skeleton from the recorded words: paste it into src/core/fixtures/index.ts, fill in `expect`,
 * and the bug becomes a regression test.
 */
export function fixtureSkeleton(events: readonly TraceEvent[], session: Record<string, unknown>): string {
  const rows: string[] = [];
  const first = events.find((e) => e.kind === "interim" || e.kind === "final" || e.kind === "typed" || (e.kind === "chat" && e.data?.phase === "answer"));
  if (!first) return "// (no speech or typed input recorded)";
  const t0 = first.t;
  let lastInterim = "";
  for (const e of events) {
    const at = Math.max(0, e.t - t0);
    const text = String(e.data?.text ?? "");
    if (e.kind === "interim" && text && text !== lastInterim) {
      rows.push(`    { at: ${at}, interim: ${JSON.stringify(text)} },`);
      lastInterim = text;
    } else if (e.kind === "final") {
      rows.push(`    { at: ${at}, final: ${JSON.stringify(text)} },`);
      lastInterim = "";
    } else if (e.kind === "typed") {
      rows.push(`    { at: ${at}, typed: ${JSON.stringify(String(e.data?.raw ?? text))} },`);
    } else if (e.kind === "chat" && e.data?.phase === "answer") {
      rows.push(`    { at: ${at}, assistant: ${JSON.stringify(text.slice(0, 60))} },`);
    }
  }
  const keep = ["mode", "handsFree"].filter((k) => k in session).map((k) => `${k}: ${JSON.stringify(session[k])}`);
  return [
    "{",
    '  name: "TODO: what went wrong",',
    `  session: { ${keep.join(", ")} },`,
    "  events: [",
    ...rows,
    "  ],",
    "  expect: [/* { to: \"chat\" | \"rules\" | \"llm\" | \"ignored\", text: \"…\" } */],",
    "},",
  ].join("\n");
}

export function buildSessionReport(r: ReportInput): string {
  const out: string[] = [];
  out.push("# Voice Canvas session report", "");
  out.push(`Generated ${new Date(r.now).toISOString()} · ${r.viewport} · ${r.userAgent}`, "");

  out.push("## Settings and state", "", fence(JSON.stringify({ settings: r.settings, session: r.session, ai: r.llm }, null, 2), "json"), "");

  out.push("## Chat conversation", "");
  if (!r.chat.length) out.push("(empty)", "");
  for (const m of r.chat) {
    out.push(`**${m.role === "user" ? "User" : "Assistant"}** ${clock(m.at)}${m.via ? ` (${m.via})` : ""}${m.status && m.status !== "done" ? ` [${m.status}${m.error ? `: ${m.error}` : ""}]` : ""}`, "", m.text || "(no text)", "");
    if (m.proposal) out.push(`Proposal — state: ${m.proposal.state}${m.proposal.note ? ` (${m.proposal.note})` : ""}`, "", fence(m.proposal.dsl, "dsl"), "");
  }

  out.push("## Voice / typed commands (what each one did)", "");
  if (!r.history.length) out.push("(none)", "");
  for (const h of r.history) {
    out.push(`- ${clock(h.at)} “${h.said}” → ${h.ok ? "OK" : "FAILED"}: ${h.result}`);
    if (h.dsl) out.push(fence(h.dsl, "dsl"));
  }
  out.push("");

  out.push("## Event timeline (newest last; times are hh:mm:ss.mmm UTC)", "");
  const t = r.trace.filter((e, i, all) => !(e.kind === "interim" && all[i + 1]?.kind === "interim")); // only the last interim of a run
  out.push(fence(t.map((e) => `${clock(e.t)} ${e.kind.padEnd(8)} ${e.data ? one(e.data) : ""}`).join("\n") || "(nothing recorded since the page loaded)"), "");

  out.push("## What the AI sees (canvas summary sent with each request)", "", fence(r.canvasSummary.join("\n")), "");

  const lines = describeElements(r);
  out.push(`## Canvas (${lines.length} shapes)`, "", fence(lines.join("\n") || "(empty)"), "");

  // Layout quality: the numbers behind "it looks cluttered", with the shapes involved.
  const q = measureLayout(r.elements as unknown as QEl[]);
  const name = (id: string) => {
    const h = r.handleOf(id);
    return h !== undefined ? `#${h}` : "arrow";
  };
  out.push(
    "## Layout quality",
    "",
    fence([describeQuality(q), ...q.problems.slice(0, 40).map((p) => `${p.kind.padEnd(10)} ${p.ids.map(name).join(" / ")}`)].join("\n")),
    "",
  );

  out.push("## Replay fixture skeleton (paste into src/core/fixtures/index.ts)", "", fence(fixtureSkeleton(r.trace, r.session), "ts"), "");
  return out.join("\n");
}
