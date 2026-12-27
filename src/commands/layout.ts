// Automatic layout so the user can focus on content, not on moving boxes:
// - autoPlaceConnected: new shapes go to the side of what they connect to
//   (callers on the left, callees on the right), siblings stacked and centred
// - placeGroup: several shapes moved together stay together
// - arrange: stack / line up a set of shapes
// - tidy: layered left-to-right layout of the whole diagram (dagre)
import dagre from "@dagrejs/dagre";
import type { Direction } from "../nlu/types";
import { measureLayout, type QEl } from "../scene/quality";
import { containsBox, isContainerShape, type Box, type Draft, type El } from "../scene/draft";

export const GAP_X = 130; // horizontal space between shapes (room for readable arrows)
export const GAP_Y = 90;
const STACK_GAP = 36; // between siblings in a stack

// Excalidraw elements are readonly unions; read binding fields loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const L = (el: El) => el as unknown as Record<string, any>;

const isLinear = (e: El) => e.type === "arrow" || e.type === "line";
const isBoundText = (e: El) => e.type === "text" && !!L(e).containerId;

/** The outermost box that (transitively) contains `id`, or `id` itself. */
export function topLevelOf(draft: Draft, id: string): string {
  const el = draft.get(id);
  if (!el) return id;
  let best: El | undefined;
  for (const c of draft.live()) {
    if (c.id === id || !isContainerShape(c) || !containsBox(c, el)) continue;
    if (!best || c.width * c.height > best.width * best.height) best = c;
  }
  return best ? best.id : id;
}

export const isTopLevel = (draft: Draft, id: string) => topLevelOf(draft, id) === id;

/** Arrow connections between top-level shapes, as [from, to]. */
function topLevelEdges(draft: Draft): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const a of draft.live().filter(isLinear)) {
    const s = L(a).startBinding?.elementId;
    const e = L(a).endBinding?.elementId;
    if (!s || !e) continue;
    const ts = topLevelOf(draft, s);
    const te = topLevelOf(draft, e);
    if (ts !== te) out.push([ts, te]);
  }
  return out;
}

const bbox = (els: El[]): Box => {
  const x0 = Math.min(...els.map((e) => e.x));
  const y0 = Math.min(...els.map((e) => e.y));
  const x1 = Math.max(...els.map((e) => e.x + e.width));
  const y1 = Math.max(...els.map((e) => e.y + e.height));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};
const overlaps = (a: Box, b: Box, m = 24) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;

/** Everything a group occupies, including what sits inside its members. */
function groupFootprint(draft: Draft, ids: string[]): Set<string> {
  const set = new Set<string>();
  for (const id of ids) {
    set.add(id);
    const t = draft.boundText(id);
    if (t) set.add(t.id);
    for (const c of draft.childrenOf(id)) {
      set.add(c.id);
      const ct = draft.boundText(c.id);
      if (ct) set.add(ct.id);
    }
  }
  return set;
}

/**
 * Moves several shapes at once. What each shape contains is recorded before
 * anything moves, so a shape passing over another box mid-way isn't captured.
 */
function moveAll(draft: Draft, targets: Array<{ id: string; x: number; y: number }>) {
  const snaps = targets.map((t) => ({ ...t, kids: draft.childrenOf(t.id).map((c) => c.id) }));
  for (const t of snaps) {
    const cur = draft.get(t.id);
    if (!cur) continue;
    const dx = Math.round(t.x) - cur.x;
    const dy = Math.round(t.y) - cur.y;
    if (!dx && !dy) continue;
    draft.moveBy(t.id, dx, dy, false);
    for (const k of t.kids) draft.moveBy(k, dx, dy, false);
  }
}

// ───────── line/box geometry for "don't draw arrows through other boxes" ─────────

type Seg = [number, number, number, number]; // x1, y1, x2, y2

/** Does the segment pass through the box (grown by `m`)? Liang–Barsky clipping. */
export function segHitsBox([x1, y1, x2, y2]: Seg, b: Box, m = 10): boolean {
  const minX = b.x - m;
  const maxX = b.x + b.w + m;
  const minY = b.y - m;
  const maxY = b.y + b.h + m;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, x1 - minX) && clip(dx, maxX - x1) && clip(-dy, y1 - minY) && clip(dy, maxY - y1) && t0 <= t1;
}

/** Straight segments of existing arrows, except those attached to `skip`. */
function arrowSegments(draft: Draft, skip: Set<string>): Seg[] {
  const out: Seg[] = [];
  for (const a of draft.live().filter(isLinear)) {
    if (skip.has(L(a).startBinding?.elementId) || skip.has(L(a).endBinding?.elementId)) continue;
    const pts = L(a).points as [number, number][];
    if (!pts?.length) continue;
    const [p0, p1] = [pts[0], pts[pts.length - 1]];
    out.push([a.x + p0[0], a.y + p0[1], a.x + p1[0], a.y + p1[1]]);
  }
  return out;
}

const centerOf = (b: Box): [number, number] => [b.x + b.w / 2, b.y + b.h / 2];

/**
 * Places `ids` together beside `anchorId`: a centred column to the left/right,
 * or a centred row above/below.
 *
 * Tries spots in rings around the anchor (directly beside it first, then
 * stepped above/below or left/right, then further out) and takes the first
 * one where the group overlaps nothing, its arrows to the anchor don't pass
 * through other boxes, and it doesn't sit on top of existing arrows.
 */
export function placeGroup(draft: Draft, ids: string[], anchorId: string, dir: Direction) {
  const anchor = draft.get(anchorId);
  const els = ids.map((id) => draft.get(id)).filter((e): e is El => !!e);
  if (!anchor || !els.length) return;
  const vertical = dir === "left" || dir === "right";
  const maxW = Math.max(...els.map((e) => e.width));
  const maxH = Math.max(...els.map((e) => e.height));
  const span = els.reduce((s, e) => s + (vertical ? e.height : e.width), 0) + STACK_GAP * (els.length - 1);
  const acx = anchor.x + anchor.width / 2;
  const acy = anchor.y + anchor.height / 2;
  const anchorBox: Box = { x: anchor.x, y: anchor.y, w: anchor.width, h: anchor.height };

  const footprint = groupFootprint(draft, ids);
  const anchorFoot = groupFootprint(draft, [anchorId]);
  const others = draft.boxes(footprint); // includes the anchor: we must not overlap it either
  const blockers = draft.boxes(new Set([...footprint, ...anchorFoot])); // what an arrow to the anchor must avoid
  const arrows = arrowSegments(draft, new Set([...footprint, ...ids]));

  /** Member boxes for a group whose top-left corner is at (ox, oy). */
  const layoutAt = (ox: number, oy: number) => {
    let cursor = vertical ? oy : ox;
    return els.map((e) => {
      const box: Box = vertical
        ? { x: ox + (maxW - e.width) / 2, y: cursor, w: e.width, h: e.height }
        : { x: cursor, y: oy + (maxH - e.height) / 2, w: e.width, h: e.height };
      cursor += (vertical ? e.height : e.width) + STACK_GAP;
      return { id: e.id, box };
    });
  };
  const isClear = (ox: number, oy: number) => {
    const group: Box = vertical ? { x: ox, y: oy, w: maxW, h: span } : { x: ox, y: oy, w: span, h: maxH };
    if (others.some((o) => overlaps(group, o))) return false;
    if (arrows.some((s) => segHitsBox(s, group, 6))) return false;
    const [ax, ay] = centerOf(anchorBox);
    return layoutAt(ox, oy).every(({ box }) => {
      const [mx, my] = centerOf(box);
      return !blockers.some((b) => segHitsBox([ax, ay, mx, my], b, 8));
    });
  };

  // Base spot: directly beside the anchor, centred on it.
  const base =
    dir === "left"
      ? { x: anchor.x - GAP_X - maxW, y: acy - span / 2 }
      : dir === "right"
        ? { x: anchor.x + anchor.width + GAP_X, y: acy - span / 2 }
        : dir === "above"
          ? { x: acx - span / 2, y: anchor.y - GAP_Y - maxH }
          : { x: acx - span / 2, y: anchor.y + anchor.height + GAP_Y };
  const outStep = vertical ? maxW + GAP_X : maxH + GAP_Y; // further away from the anchor
  const outSign = dir === "left" || dir === "above" ? -1 : 1;
  const sideStep = span + STACK_GAP * 2; // along the anchor's side

  let chosen: { x: number; y: number } | null = null;
  search: for (let ring = 0; ring < 4; ring++) {
    for (const j of [0, 1, -1, 2, -2, 3, -3]) {
      const out = ring * outStep * outSign;
      const side = j * sideStep;
      const x = vertical ? base.x + out : base.x + side;
      const y = vertical ? base.y + side : base.y + out;
      if (isClear(x, y)) {
        chosen = { x, y };
        break search;
      }
    }
  }
  // Crowded canvas: fall back to sliding straight outward until nothing overlaps.
  if (!chosen) {
    chosen = { ...base };
    for (let i = 0; i < 12 && others.some((o) => overlaps(vertical ? { x: chosen!.x, y: chosen!.y, w: maxW, h: span } : { x: chosen!.x, y: chosen!.y, w: span, h: maxH }, o)); i++) {
      if (vertical) chosen.x += outSign * outStep;
      else chosen.y += outSign * outStep;
    }
  }

  moveAll(
    draft,
    layoutAt(chosen.x, chosen.y).map(({ id, box }) => ({ id, x: box.x, y: box.y })),
  );
}

/**
 * Repositions newly created top-level shapes next to what they are connected
 * to: a shape with an arrow *to* X goes left of X, one with an arrow *from* X
 * goes right of X. Shapes sharing the same anchor and side are stacked.
 * Chains (A → B → existing) are resolved outward from the existing shape.
 */
export function autoPlaceConnected(draft: Draft, newIds: string[]) {
  const pending = new Set(newIds.filter((id) => draft.get(id) && !draft.get(id)!.isDeleted && isTopLevel(draft, id)));
  if (!pending.size) return;
  const edges = topLevelEdges(draft);
  for (let round = 0; round < 8 && pending.size; round++) {
    const groups = new Map<string, { anchor: string; dir: Direction; ids: string[] }>();
    for (const id of newIds) {
      if (!pending.has(id)) continue;
      const out = edges.find(([s, e]) => s === id && !pending.has(e));
      const inc = edges.find(([s, e]) => e === id && !pending.has(s));
      const hit = out ? { anchor: out[1], dir: "left" as const } : inc ? { anchor: inc[0], dir: "right" as const } : null;
      if (!hit) continue;
      const key = `${hit.anchor}|${hit.dir}`;
      if (!groups.has(key)) groups.set(key, { ...hit, ids: [] });
      groups.get(key)!.ids.push(id);
    }
    if (!groups.size) break; // remaining ones aren't connected to anything placed
    for (const g of groups.values()) {
      placeGroup(draft, g.ids, g.anchor, g.dir);
      g.ids.forEach((id) => pending.delete(id));
    }
  }
}

/** Stacks shapes in a column (or lines them up in a row), starting from the first one's position. */
export function arrange(draft: Draft, ids: string[], layout: "row" | "column") {
  const els = ids.map((id) => draft.get(id)).filter((e): e is El => !!e);
  if (els.length < 2) return;
  const first = els[0];
  const cx = first.x + first.width / 2;
  const cy = first.y + first.height / 2;
  let cursor = layout === "column" ? first.y : first.x;
  const targets: Array<{ id: string; x: number; y: number }> = [];
  for (const e of els) {
    if (layout === "column") targets.push({ id: e.id, x: cx - e.width / 2, y: cursor });
    else targets.push({ id: e.id, x: cursor, y: cy - e.height / 2 });
    cursor += (layout === "column" ? e.height : e.width) + STACK_GAP;
  }
  moveAll(draft, targets);
}

/** Layered left-to-right layout of all top-level shapes, keeping the diagram's top-left corner in place. */
export function tidy(draft: Draft): number {
  const nodes = draft
    .live()
    .filter((e) => !isLinear(e) && !isBoundText(e) && isTopLevel(draft, e.id));
  if (nodes.length < 2) return nodes.length;
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 50, ranksep: GAP_X + 20, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.width, height: n.height });
  for (const [s, e] of topLevelEdges(draft)) if (g.hasNode(s) && g.hasNode(e)) g.setEdge(s, e);
  dagre.layout(g);

  const before = bbox(nodes);
  const placed = nodes.map((n) => {
    const p = g.node(n.id) as { x: number; y: number };
    return { id: n.id, x: p.x - n.width / 2, y: p.y - n.height / 2 };
  });
  const minX = Math.min(...placed.map((p) => p.x));
  const minY = Math.min(...placed.map((p) => p.y));
  moveAll(draft, placed.map((p) => ({ id: p.id, x: before.x + p.x - minX, y: before.y + p.y - minY })));
  return nodes.length;
}

/**
 * After new connections: if arrows now run through shapes or cross each other, re-lay out just the connected part of
 * the diagram (layered, left to right), keeping its top-left corner where it was. Other parts are not moved, except
 * that the re-laid-out part steps below them if it would land on top of one. A diagram that is already clean is left alone.
 * Returns how many shapes were moved into place.
 */
export function untangle(draft: Draft, seedIds: string[]): number {
  const edges = topLevelEdges(draft);
  const seeds = seedIds.map((id) => topLevelOf(draft, id)).filter((id) => draft.get(id));
  if (!seeds.length) return 0;
  // the connected part (arrows in either direction) around the shapes that were just connected
  const part = new Set<string>(seeds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [s, e] of edges) {
      if (part.has(s) !== part.has(e)) {
        part.add(s);
        part.add(e);
        grew = true;
      }
    }
  }
  if (part.size < 3) return 0; // two shapes side by side cannot tangle
  const live = draft.live();
  // only act when this part really is tangled
  const q = measureLayout(live as unknown as QEl[]);
  const mine = new Set(live.filter((e) => isLinear(e) && [L(e).startBinding?.elementId, L(e).endBinding?.elementId].some((id) => id && part.has(topLevelOf(draft, id)))).map((e) => e.id));
  const tangled = q.problems.some((p) => (p.kind === "throughBox" || p.kind === "crossing" || p.kind === "overlap") && p.ids.some((id) => mine.has(id) || part.has(id)));
  if (!tangled) return 0;

  const nodes = [...part].map((id) => draft.get(id)!).filter(Boolean);
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 50, ranksep: GAP_X + 20, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.width, height: n.height });
  for (const [s, e] of edges) if (part.has(s) && part.has(e)) g.setEdge(s, e);
  dagre.layout(g);
  const before = bbox(nodes);
  const raw = nodes.map((n) => {
    const p = g.node(n.id) as { x: number; y: number };
    return { id: n.id, x: p.x - n.width / 2, y: p.y - n.height / 2, w: n.width, h: n.height };
  });
  const minX = Math.min(...raw.map((p) => p.x));
  const minY = Math.min(...raw.map((p) => p.y));
  let placed = raw.map((p) => ({ ...p, x: before.x + p.x - minX, y: before.y + p.y - minY }));
  // keep clear of everything that is not part of this diagram
  const others = live.filter((e) => !isLinear(e) && !isBoundText(e) && isTopLevel(draft, e.id) && !part.has(e.id));
  const hits = (ps: typeof placed) => {
    const b = { x: Math.min(...ps.map((p) => p.x)), y: Math.min(...ps.map((p) => p.y)), w: Math.max(...ps.map((p) => p.x + p.w)) - Math.min(...ps.map((p) => p.x)), h: Math.max(...ps.map((p) => p.y + p.h)) - Math.min(...ps.map((p) => p.y)) };
    return others.some((o) => overlaps(b, { x: o.x, y: o.y, w: o.width, h: o.height }, 40));
  };
  if (others.length && hits(placed)) {
    const bottom = Math.max(...others.map((o) => o.y + o.height));
    const top = Math.min(...placed.map((p) => p.y));
    placed = placed.map((p) => ({ ...p, y: p.y - top + bottom + GAP_Y }));
  }
  moveAll(draft, placed.map((p) => ({ id: p.id, x: p.x, y: p.y })));
  return placed.length;
}

// ───────── Excalidraw's align / distribute / flip ─────────

/** Aligns shapes to the selection's left/centre/right/top/middle/bottom, like Excalidraw. */
export function align(draft: Draft, ids: string[], edge: "left" | "center" | "right" | "top" | "middle" | "bottom") {
  const els = ids.map((id) => draft.get(id)).filter((e): e is El => !!e);
  if (els.length < 2) return;
  const b = bbox(els);
  moveAll(
    draft,
    els.map((e) => {
      let { x, y } = e;
      if (edge === "left") x = b.x;
      else if (edge === "right") x = b.x + b.w - e.width;
      else if (edge === "center") x = b.x + b.w / 2 - e.width / 2;
      else if (edge === "top") y = b.y;
      else if (edge === "bottom") y = b.y + b.h - e.height;
      else y = b.y + b.h / 2 - e.height / 2;
      return { id: e.id, x, y };
    }),
  );
}

/** Spaces shapes evenly between the outermost two, like Excalidraw's distribute. */
export function distribute(draft: Draft, ids: string[], axis: "horizontal" | "vertical") {
  const els = ids.map((id) => draft.get(id)).filter((e): e is El => !!e);
  if (els.length < 3) return;
  const h = axis === "horizontal";
  const sorted = [...els].sort((a, b) => (h ? a.x + a.width / 2 - (b.x + b.width / 2) : a.y + a.height / 2 - (b.y + b.height / 2)));
  const start = h ? sorted[0].x : sorted[0].y;
  const last = sorted[sorted.length - 1];
  const end = h ? last.x + last.width : last.y + last.height;
  const total = sorted.reduce((s, e) => s + (h ? e.width : e.height), 0);
  const gap = (end - start - total) / (sorted.length - 1);
  let cursor = start;
  moveAll(
    draft,
    sorted.map((e) => {
      const pos = h ? { id: e.id, x: cursor, y: e.y } : { id: e.id, x: e.x, y: cursor };
      cursor += (h ? e.width : e.height) + gap;
      return pos;
    }),
  );
}

/** Mirrors shapes' positions within their bounding box (horizontal = left↔right). */
export function flip(draft: Draft, ids: string[], axis: "horizontal" | "vertical") {
  const els = ids.map((id) => draft.get(id)).filter((e): e is El => !!e);
  if (!els.length) return;
  const b = bbox(els);
  moveAll(
    draft,
    els.map((e) =>
      axis === "horizontal" ? { id: e.id, x: b.x + b.x + b.w - (e.x + e.width), y: e.y } : { id: e.id, x: e.x, y: b.y + b.y + b.h - (e.y + e.height) },
    ),
  );
}
