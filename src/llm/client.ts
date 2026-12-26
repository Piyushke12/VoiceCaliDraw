import { prettyLabel } from "../nlu/parse";
import type { Command, Placement, Ref, StylePatch, TargetKind, PropPatch } from "../nlu/types";
import type { IntentRequest, IntentResponse, LlmCommand } from "./types";

/** Asks the server's LLM endpoint to interpret a sentence. */
/** Sends the sentence plus the live canvas summary (see sceneSummary.ts). */
export async function askIntent(text: string, canvas: string[], signal?: AbortSignal): Promise<IntentResponse> {
  const body: IntentRequest = { text, canvas };
  try {
    const res = await fetch("/api/intent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return (await res.json()) as IntentResponse;
  } catch (e) {
    return { ok: false, code: "upstream", error: `Couldn't reach the language model: ${String((e as Error).message ?? e)}` };
  }
}

export type StreamResult =
  | { ok: true; count: number; model: string; ms: number }
  | { ok: false; error: string; code: "not_configured" | "bad_request" | "upstream" | "timeout" | "aborted"; count: number };

/**
 * Same as askIntent, but `onCommand` is called for each command as soon as the model has written it,
 * so the first command can run while the rest is still being generated. The server sends NDJSON lines.
 */
export async function askIntentStream(
  text: string,
  canvas: string[],
  onCommand: (c: LlmCommand, dsl?: string) => void,
  signal?: AbortSignal,
): Promise<StreamResult> {
  let count = 0;
  try {
    const res = await fetch("/api/intent?stream=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, canvas } satisfies IntentRequest),
      signal,
    });
    if (!res.body) return { ok: false, code: "upstream", error: "No response stream.", count };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let result: StreamResult | null = null;
    const handle = (line: string) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as
        | { type: "command"; command: LlmCommand; dsl?: string }
        | { type: "done"; model: string; ms: number }
        | { type: "error"; code: "not_configured" | "bad_request" | "upstream" | "timeout"; error: string };
      if (msg.type === "command") {
        count++;
        onCommand(msg.command, msg.dsl);
      } else if (msg.type === "done") result = { ok: true, count, model: msg.model, ms: msg.ms };
      else result = { ok: false, code: msg.code, error: msg.error, count };
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        handle(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    handle(buf);
    return result ?? { ok: false, code: "upstream", error: "The language model's answer was cut off.", count };
  } catch (e) {
    if (signal?.aborted) return { ok: false, code: "aborted", error: "Cancelled.", count };
    return { ok: false, code: "upstream", error: `Couldn't reach the language model: ${String((e as Error).message ?? e)}`, count };
  }
}

/** Fire-and-forget: opens the connection and primes the prompt so the first real request is faster. */
export function warmIntent() {
  void fetch("/api/intent?warm=1").catch(() => {});
}

export async function intentStatus(): Promise<{ configured: boolean; model: string } | null> {
  try {
    const res = await fetch("/api/intent");
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// ───────────── LLM output → Command ─────────────

const DIRS = new Set(["left", "right", "above", "below", "inside"]);

export function toRef(raw: string): Ref | null {
  const s = String(raw ?? "").trim().replace(/^["“]|["”]$/g, "");
  if (!s) return null;
  const lower = s.toLowerCase();
  let m: RegExpMatchArray | null;
  if ((m = lower.match(/^#?(\d+)$/))) return { kind: "handle", n: Number(m[1]) };
  // "arrow #27 -> #24", "#27->#24", "arrow 27 to 24"
  if ((m = lower.match(/^(?:arrow|line|connection)?\s*#?(\d+)\s*(?:->|→|to|-)\s*#?(\d+)$/))) {
    return { kind: "between", from: { kind: "handle", n: Number(m[1]) }, to: { kind: "handle", n: Number(m[2]) } };
  }
  if (/^(it|this|that|this one|that one)$/.test(lower)) return { kind: "pronoun", plural: false };
  if (/^(them|both|these|those)$/.test(lower)) return { kind: "pronoun", plural: true };
  if (lower === "selection" || lower === "selected") return { kind: "selection" };
  if (lower === "all" || lower === "everything") return { kind: "all" };
  if ((m = lower.match(/^all:(rectangle|ellipse|diamond|text|arrow)$/))) return { kind: "all", shape: m[1] as TargetKind };
  return { kind: "desc", label: s };
}

function refOf(list: string[] | undefined): Ref | null {
  const refs = (list ?? []).map(toRef).filter((r): r is Ref => r !== null);
  if (!refs.length) return null;
  return refs.length === 1 ? refs[0] : { kind: "list", items: refs };
}

function styleOf(c: LlmCommand): StylePatch {
  const s: StylePatch = {};
  if (c.color) s.color = { name: c.color, target: c.color_part ?? "auto" };
  if (c.stroke_style) s.strokeStyle = c.stroke_style;
  if (c.stroke_width && c.stroke_width !== "extra_thick") s.strokeWidth = c.stroke_width;
  if (c.no_fill) s.noFill = true;
  return s;
}

/** Every Excalidraw property the model set on a style/create command. */
function propsOf(c: LlmCommand): PropPatch | undefined {
  const p: PropPatch = {};
  if (c.stroke_color) p.strokeColor = c.stroke_color;
  if (c.background_color) p.backgroundColor = c.background_color;
  if (c.text_color) p.textColor = c.text_color;
  if (c.fill_style) p.fillStyle = c.fill_style;
  if (c.stroke_width === "extra_thick") p.strokeWidth = 4;
  if (c.sloppiness) p.roughness = ({ architect: 0, artist: 1, cartoonist: 2 } as const)[c.sloppiness];
  if (typeof c.opacity === "number") p.opacity = c.opacity <= 1 && c.opacity > 0 ? c.opacity * 100 : c.opacity;
  if (c.edges) p.edges = c.edges;
  if (typeof c.font_size === "number" && c.font_size > 0) p.fontSize = c.font_size;
  if (c.font_family) p.fontFamily = c.font_family;
  if (c.text_align) p.textAlign = c.text_align;
  if (c.vertical_align) p.verticalAlign = c.vertical_align;
  if (typeof c.width === "number" && c.width > 0) p.width = c.width;
  if (typeof c.height === "number" && c.height > 0) p.height = c.height;
  if (typeof c.x === "number") p.x = c.x;
  if (typeof c.y === "number") p.y = c.y;
  if (typeof c.angle === "number") p.angle = c.angle;
  if (c.start_arrowhead) p.startArrowhead = c.start_arrowhead as PropPatch["startArrowhead"];
  if (c.end_arrowhead) p.endArrowhead = c.end_arrowhead as PropPatch["endArrowhead"];
  if (c.arrow_type) p.arrowType = c.arrow_type;
  if (c.link) p.link = c.link; // empty strings from the model must not clear an existing link
  return Object.keys(p).length ? p : undefined;
}

/** Converts and validates the model's commands. Invalid entries are dropped. */
export function toCommands(list: LlmCommand[]): Command[] {
  const out: Command[] = [];
  for (const c of list ?? []) {
    if (!c || typeof c !== "object") continue;
    const target = refOf(c.targets);
    const placement: Placement | undefined =
      c.position && DIRS.has(c.position) ? { dir: c.position, ...(c.relative_to && toRef(c.relative_to) ? { of: toRef(c.relative_to)! } : {}) } : undefined;
    switch (c.action) {
      case "create": {
        const labels = (c.labels ?? []).map((l) => String(l).trim()).filter(Boolean).map(prettyLabel);
        const count = Math.max(labels.length, Math.round(c.count ?? 0), 1);
        const style = styleOf(c);
        out.push({ type: "create", shape: c.shape ?? "rectangle", count, labels, style: Object.keys(style).length ? style : undefined, placement, layout: c.layout ?? "row" });
        // Properties given at creation ("a dashed blue box with a red border") apply to the new shapes
        const props = propsOf(c);
        if (props) out.push({ type: "style", target: { kind: "pronoun", plural: count > 1 }, style: {}, props });
        break;
      }
      case "connect": {
        const from = refOf(c.from);
        const to = refOf(c.to);
        if (from && to)
          out.push({
            type: "connect",
            chain: [from, to],
            label: c.arrow_label ? prettyLabel(c.arrow_label) : undefined,
            style: c.stroke_style ? { strokeStyle: c.stroke_style } : undefined,
            ...(c.both_ways ? { bothWays: true } : {}),
          });
        else if (target) out.push({ type: "connect", chain: [target] });
        break;
      }
      case "move":
        if (target && !placement && (typeof c.x === "number" || typeof c.y === "number")) {
          out.push({ type: "style", target, style: {}, props: { ...(typeof c.x === "number" ? { x: c.x } : {}), ...(typeof c.y === "number" ? { y: c.y } : {}) } });
          break;
        }
        if (target && placement?.of) out.push({ type: "move", target, placement });
        else if (target && placement && placement.dir !== "inside") out.push({ type: "nudge", target, dir: placement.dir, amount: Math.abs(c.amount ?? 160) });
        break;
      case "nudge":
        if (target && placement && placement.dir !== "inside") out.push({ type: "nudge", target, dir: placement.dir, amount: Math.abs(c.amount ?? 160) });
        break;
      case "delete":
        if (target) out.push({ type: "delete", target });
        break;
      case "style": {
        const style = styleOf(c);
        const props = propsOf(c);
        if (target && (Object.keys(style).length || props)) out.push({ type: "style", target, style, props });
        break;
      }
      case "change_type":
        if (target && c.shape && ["rectangle", "ellipse", "diamond"].includes(c.shape)) out.push({ type: "changeType", target, shape: c.shape as "rectangle" | "ellipse" | "diamond" });
        break;
      case "duplicate":
        if (target) out.push({ type: "duplicate", target, count: Math.max(1, Math.round(c.count ?? 1)) });
        break;
      case "group":
      case "ungroup":
        if (target) out.push({ type: c.action, target });
        break;
      case "lock":
      case "unlock":
        if (target) out.push({ type: "lock", target, locked: c.action === "lock" });
        break;
      case "bring_to_front":
      case "send_to_back":
      case "bring_forward":
      case "send_backward":
        if (target)
          out.push({ type: "layer", target, to: ({ bring_to_front: "front", send_to_back: "back", bring_forward: "forward", send_backward: "backward" } as const)[c.action] });
        break;
      case "align":
        if (target && c.align) out.push({ type: "align", target, edge: c.align });
        break;
      case "distribute":
        if (target) out.push({ type: "distribute", target, axis: c.axis ?? "horizontal" });
        break;
      case "flip":
        if (target) out.push({ type: "flip", target, axis: c.axis ?? "horizontal" });
        break;
      case "frame":
        out.push({ type: "frame", target: target ?? undefined, name: c.name ?? c.labels?.[0] });
        break;
      case "canvas":
        if (c.background_color || c.grid !== undefined || c.theme) out.push({ type: "canvas", background: c.background_color, grid: c.grid, theme: c.theme });
        break;
      case "relabel":
        if (target && c.text?.trim()) out.push(c.find?.trim() ? { type: "relabel", target, text: c.text.trim(), find: c.find.trim() } : { type: "relabel", target, text: prettyLabel(c.text) });
        break;
      case "resize":
        if (target && c.factor && c.factor > 0) out.push({ type: "resize", target, factor: c.factor });
        else if (target && (c.width || c.height || c.font_size)) out.push({ type: "style", target, style: {}, props: propsOf(c) });
        break;
      case "select":
        if (target) out.push({ type: "select", target });
        break;
      case "deselect":
        out.push({ type: "deselect" });
        break;
      case "undo":
      case "redo":
        out.push({ type: c.action, times: Math.max(1, Math.round(c.times ?? 1)) });
        break;
      case "arrange":
        if (target) out.push({ type: "arrange", target, layout: c.layout ?? "column" });
        break;
      case "tidy":
        out.push({ type: "tidy" });
        break;
      case "zoom_to_fit":
        out.push({ type: "zoomToFit" });
        break;
      case "clear":
        out.push({ type: "clear" });
        break;
      case "help":
        out.push({ type: "help" });
        break;
    }
  }
  return out;
}


