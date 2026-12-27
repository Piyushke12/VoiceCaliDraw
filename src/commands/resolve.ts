import { PALETTE } from "../scene/palette";
import type { ColorName, Ref, TargetKind } from "../nlu/types";

/** Engine-agnostic view of one addressable element. */
export interface SceneNode {
  id: string;
  kind: TargetKind | "other";
  handle?: number;
  label: string;
  fill: string;
  stroke: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Creation order (higher = newer). */
  order: number;
  /** Id of the smallest box this element sits inside, if any. */
  inside?: string;
  /** For arrows: ids of the elements they start/end at. */
  start?: string;
  end?: string;
}

export interface ResolveCtx {
  nodes: SceneNode[];
  /** Currently selected ids (after previous commands in the same utterance). */
  selected: string[];
  /** Recently created/touched ids, newest last. */
  recent: string[];
  /** Answers to earlier "which one?" questions, by ref identity -> handles. */
  overrides?: Map<Ref, number[]>;
  /**
   * “it” should mean a shape rather than a just-drawn arrow (e.g. “make it green”
   * right after “…and connect them”). Off for commands where arrows are natural
   * targets, like “label it retry”.
   */
  preferShapes?: boolean;
}

export type Resolution =
  | { status: "ok"; nodes: SceneNode[] }
  | { status: "ambiguous"; candidates: SceneNode[]; ref: Ref }
  | { status: "none"; message: string };

const ok = (nodes: SceneNode[]): Resolution => ({ status: "ok", nodes });
const none = (message: string): Resolution => ({ status: "none", message });

export function resolve(ref: Ref, ctx: ResolveCtx): Resolution {
  const override = ctx.overrides?.get(ref);
  if (override) {
    const picked = ctx.nodes.filter((n) => n.handle !== undefined && override.includes(n.handle));
    if (picked.length) return ok(picked);
  }

  const byId = new Map(ctx.nodes.map((n) => [n.id, n]));
  const fromIds = (ids: string[]) => ids.map((id) => byId.get(id)).filter((n): n is SceneNode => !!n);

  switch (ref.kind) {
    case "handle": {
      const n = ctx.nodes.find((x) => x.handle === ref.n);
      return n ? ok([n]) : none(`There's no number ${ref.n} on the canvas.`);
    }
    case "selection": {
      const sel = fromIds(ctx.selected);
      return sel.length ? ok(sel) : none("Nothing is selected.");
    }
    case "pronoun": {
      const sel = fromIds(ctx.selected);
      if (!ref.plural) {
        if (ctx.preferShapes && sel.length && sel.every((n) => n.kind === "arrow")) {
          const lastShape = fromIds(ctx.recent)
            .filter((n) => n.kind !== "arrow")
            .pop();
          if (lastShape) return ok([lastShape]);
        }
        if (sel.length) return ok(sel);
        const last = fromIds(ctx.recent).pop();
        return last ? ok([last]) : none("I'm not sure what “it” refers to. Try a number, like “box 2”.");
      }
      if (sel.length >= 2) return ok(sel);
      const recent = fromIds(ctx.recent).filter((n) => n.kind !== "arrow");
      if (recent.length >= 2) return ok(recent.slice(-2));
      return none("I'm not sure which ones you mean. Try numbers, like “2 and 3”.");
    }
    case "all": {
      const all = ctx.nodes.filter((n) => n.kind !== "other" && (!ref.shape || n.kind === ref.shape));
      return all.length ? ok(all) : none(ref.shape ? `There are no ${plural(ref.shape)}.` : "The canvas is empty.");
    }
    case "between": {
      const a = resolve(ref.from, ctx);
      const b = resolve(ref.to, ctx);
      if (a.status !== "ok") return a;
      if (b.status !== "ok") return b;
      const ends = (x: SceneNode) => [x.start, x.end];
      const arrows = ctx.nodes.filter(
        (n) =>
          n.kind === "arrow" &&
          a.nodes.some((p) => b.nodes.some((q) => {
            const [s, e] = ends(n);
            return (s === p.id && e === q.id) || (s === q.id && e === p.id);
          })),
      );
      const exact = arrows.filter((n) => a.nodes.some((p) => p.id === n.start) && b.nodes.some((q) => q.id === n.end));
      if (exact.length) return ok(exact);
      if (arrows.length) return ok(arrows);
      return none(`There's no arrow between ${a.nodes[0].label || "those"} and ${b.nodes[0].label || "that"}.`);
    }
    case "list": {
      const out: SceneNode[] = [];
      for (const item of ref.items) {
        const r = resolve(item, ctx);
        if (r.status !== "ok") {
          // "terms and conditions" may be a single label rather than a list
          if (ref.raw) {
            const whole = resolve({ kind: "desc", label: ref.raw }, ctx);
            if (whole.status === "ok") return whole;
          }
          return r;
        }
        for (const n of r.nodes) if (!out.includes(n)) out.push(n);
      }
      return ok(out);
    }
    case "desc":
      return resolveDesc(ref, ctx);
  }
}

function resolveDesc(ref: Extract<Ref, { kind: "desc" }>, ctx: ResolveCtx): Resolution {
  let candidates = ctx.nodes.filter((n) => n.kind !== "other");
  if (ref.shape) candidates = candidates.filter((n) => n.kind === ref.shape);
  else candidates = candidates.filter((n) => n.kind !== "arrow" || !!ref.label);
  if (ref.color) candidates = candidates.filter((n) => colorName(n.fill) === ref.color || colorName(n.stroke) === ref.color);

  let scored = candidates.map((n) => ({ n, score: ref.label ? labelScore(ref.label, n.label) : 1 }));
  if (ref.label) scored = scored.filter((s) => s.score >= 0.7).sort((a, b) => b.score - a.score);

  if (!scored.length) return none(`I couldn't find ${describe(ref)}.`);

  if (ref.ordinal) {
    const sorted = [...scored].sort((a, b) => a.n.order - b.n.order);
    return ok([ref.ordinal === "last" ? sorted[sorted.length - 1].n : sorted[0].n]);
  }
  if (scored.length === 1) return ok([scored[0].n]);

  if (ref.label && scored[0].score - scored[1].score >= 0.15) return ok([scored[0].n]);

  const top = ref.label ? scored.filter((s) => scored[0].score - s.score < 0.15) : scored;
  // Prefer the single selected candidate, if the user pointed at one
  const selected = top.filter((s) => ctx.selected.includes(s.n.id));
  if (selected.length === 1) return ok([selected[0].n]);

  return { status: "ambiguous", candidates: top.map((s) => s.n), ref };
}

export function describe(ref: Extract<Ref, { kind: "desc" }>): string {
  const parts = ["a"];
  if (ref.color) parts.push(ref.color);
  parts.push(ref.shape ? noun(ref.shape) : "shape");
  if (ref.label) parts.push(`called “${ref.label}”`);
  return parts.join(" ");
}

export const noun = (k: TargetKind | "other"): string =>
  ({ rectangle: "box", ellipse: "circle", diamond: "diamond", text: "text", arrow: "arrow", frame: "frame", other: "element" })[k];

const plural = (k: TargetKind) => (k === "rectangle" ? "boxes" : `${noun(k)}s`);

// ───────────────────────── fuzzy label matching ─────────────────────────

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function labelScore(query: string, label: string): number {
  const q = clean(query);
  const l = clean(label);
  if (!q || !l) return 0;
  if (q === l) return 1;
  const qt = q.split(" ");
  const lt = l.split(" ");
  if (qt.every((t) => lt.includes(t))) return 0.9;
  if (lt.every((t) => qt.includes(t))) return 0.8;
  // Token-wise fuzzy match (handles ASR slips like "log in" vs "login")
  const joined = 1 - levenshtein(q.replace(/ /g, ""), l.replace(/ /g, "")) / Math.max(q.length, l.length);
  const tokenAvg =
    qt.reduce((acc, t) => acc + Math.max(...lt.map((x) => 1 - levenshtein(t, x) / Math.max(t.length, x.length))), 0) / qt.length;
  return Math.max(joined, tokenAvg * 0.9);
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

// ───────────────────────── colour naming ─────────────────────────

function hexToRgb(hex: string): [number, number, number] | null {
  const m = hex.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Nearest named colour for an element colour, or undefined when transparent / too far off. */
export function colorName(hex: string): ColorName | undefined {
  const rgb = hexToRgb(hex);
  if (!rgb) return undefined;
  let best: ColorName | undefined;
  let bestD = Infinity;
  for (const [name, { fill, stroke }] of Object.entries(PALETTE) as [ColorName, { fill: string; stroke: string }][]) {
    for (const c of [fill, stroke]) {
      const p = hexToRgb(c)!;
      const d = Math.hypot(rgb[0] - p[0], rgb[1] - p[1], rgb[2] - p[2]);
      if (d < bestD) {
        bestD = d;
        best = name;
      }
    }
  }
  return bestD < 90 ? best : undefined;
}

/** Where `find` is in `label`: exact (ignoring case), else the run of words that sounds most like it ("chunk bar chunk" ≈ "chunk by chunk"). */
export function findPart(label: string, find: string): { start: number; end: number } | null {
  const at = label.toLowerCase().indexOf(find.toLowerCase());
  if (at >= 0) return { start: at, end: at + find.length };
  const words = [...label.matchAll(/[A-Za-z0-9'-]+/g)].map((m) => ({ w: m[0], start: m.index!, end: m.index! + m[0].length }));
  const n = find.trim().split(/\s+/).length;
  let best: { start: number; end: number; score: number } | null = null;
  for (let i = 0; i + n <= words.length; i++) {
    const seg = words.slice(i, i + n);
    const score = labelScore(find, seg.map((x) => x.w).join(" "));
    if (score >= 0.75 && (!best || score > best.score)) best = { start: seg[0].start, end: seg[n - 1].end, score };
  }
  return best;
}
