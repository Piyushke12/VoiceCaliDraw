// How tidy is a diagram? A pure measurement over the scene's elements (no browser APIs), so it can be unit-tested,
// printed in the "Copy session" report, and used to check that a layout change really helped.
//
// Counted problems (each lists the shapes involved, so a report can say WHICH ones):
//   overlap     two shapes cover each other (a shape inside its container is fine)
//   throughBox  an arrow passes across a shape that is not one of its ends (or a container of its ends)
//   crossing    two arrows cross each other
//   cramped     two shapes are closer than a readable arrow length
//   misaligned  two shapes that look like they should line up are a few pixels off
//   loose       an arrow with an end attached to nothing
// The score is 100 for a clean diagram and falls with each problem, relative to the diagram's size.

export interface QEl {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  containerId?: string | null;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
  points?: readonly (readonly [number, number])[];
  text?: string;
  customData?: { iconArt?: string };
}

export interface Problem {
  kind: "overlap" | "throughBox" | "crossing" | "cramped" | "misaligned" | "loose";
  ids: string[];
}

export interface Quality {
  score: number;
  shapes: number;
  arrows: number;
  counts: Record<Problem["kind"], number>;
  problems: Problem[];
}

const SHAPES = new Set(["rectangle", "ellipse", "diamond", "frame", "text"]);
const MIN_GAP = 40; // closer than this and an arrow has no room to be read
const MIN_GAP_INSIDE = 12; // items stacked inside a container are meant to sit close
const ALIGN_SLACK: [number, number] = [3, 24]; // off by 3–24 px reads as "meant to line up, didn't"

interface B {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const inside = (o: B, i: B) => i.x >= o.x - 2 && i.y >= o.y - 2 && i.x + i.w <= o.x + o.w + 2 && i.y + i.h <= o.y + o.h + 2 && o.w * o.h > i.w * i.h;
const area = (a: B, b: B) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const gapBetween = (a: B, b: B) => Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)), Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));

type Seg = [number, number, number, number];

/** Does the segment pass through the inside of the box (shrunk by `m` so grazing an edge doesn't count)? */
function segCrossesBox([x1, y1, x2, y2]: Seg, b: B, m = 4): boolean {
  const minX = b.x + m;
  const maxX = b.x + b.w - m;
  const minY = b.y + m;
  const maxY = b.y + b.h - m;
  if (maxX <= minX || maxY <= minY) return false;
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  for (const [p, q] of [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return t0 < t1;
}

/** Proper crossing of two segments (touching at an end does not count). */
function segsCross(a: Seg, b: Seg): boolean {
  const d = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = d(b[0], b[1], b[2], b[3], a[0], a[1]);
  const d2 = d(b[0], b[1], b[2], b[3], a[2], a[3]);
  const d3 = d(a[0], a[1], a[2], a[3], b[0], b[1]);
  const d4 = d(a[0], a[1], a[2], a[3], b[2], b[3]);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export function measureLayout(elements: readonly QEl[]): Quality {
  const live = elements.filter((e) => !e.isDeleted && !e.customData?.iconArt);
  const boxes: B[] = live
    .filter((e) => SHAPES.has(e.type) && !(e.type === "text" && e.containerId))
    .map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height }));
  const arrows = live.filter((e) => e.type === "arrow" || e.type === "line");
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const problems: Problem[] = [];

  // containers of a shape (everything that encloses it)
  const enclosing = (b: B) => boxes.filter((o) => o.id !== b.id && inside(o, b)).map((o) => o.id);
  const encl = new Map(boxes.map((b) => [b.id, new Set(enclosing(b))]));
  const related = (a: B, b: B) => encl.get(a.id)!.has(b.id) || encl.get(b.id)!.has(a.id);

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (related(a, b)) continue;
      const ov = area(a, b);
      if (ov > 0) problems.push({ kind: "overlap", ids: [a.id, b.id] });
      else if (gapBetween(a, b) < (encl.get(a.id)!.size ? MIN_GAP_INSIDE : MIN_GAP) && encl.get(a.id)!.size === encl.get(b.id)!.size) problems.push({ kind: "cramped", ids: [a.id, b.id] });
    }
  }

  // alignment: only compare shapes at the same nesting level that sit side by side or stacked
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (related(a, b) || encl.get(a.id)!.size !== encl.get(b.id)!.size) continue;
      const off = (p: number, q: number) => Math.abs(p - q) >= ALIGN_SLACK[0] && Math.abs(p - q) <= ALIGN_SLACK[1];
      const beside = Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) <= ALIGN_SLACK[1];
      const stacked = Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) <= ALIGN_SLACK[1];
      if ((beside && off(a.y + a.h / 2, b.y + b.h / 2)) || (stacked && off(a.x + a.w / 2, b.x + b.w / 2))) problems.push({ kind: "misaligned", ids: [a.id, b.id] });
    }
  }

  const segs: Array<{ id: string; seg: Seg; ends: string[] }> = [];
  for (const a of arrows) {
    const s = a.startBinding?.elementId;
    const e = a.endBinding?.elementId;
    if (!s || !e || !byId.has(s) || !byId.has(e)) {
      problems.push({ kind: "loose", ids: [a.id] });
      continue;
    }
    const pts = a.points;
    if (!pts?.length) continue;
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const ok = new Set([s, e, ...encl.get(s)!, ...encl.get(e)!]);
    const seg: Seg = [a.x + p0[0], a.y + p0[1], a.x + p1[0], a.y + p1[1]];
    segs.push({ id: a.id, seg, ends: [s, e] });
    for (const b of boxes) if (!ok.has(b.id) && segCrossesBox(seg, b)) problems.push({ kind: "throughBox", ids: [a.id, b.id] });
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].ends.some((x) => segs[j].ends.includes(x))) continue; // arrows meeting at a shape are expected to touch
      if (segsCross(segs[i].seg, segs[j].seg)) problems.push({ kind: "crossing", ids: [segs[i].id, segs[j].id] });
    }
  }

  const counts: Quality["counts"] = { overlap: 0, throughBox: 0, crossing: 0, cramped: 0, misaligned: 0, loose: 0 };
  for (const p of problems) counts[p.kind]++;
  const weight: Record<Problem["kind"], number> = { overlap: 8, throughBox: 6, crossing: 3, cramped: 2, misaligned: 1.5, loose: 4 };
  const penalty = (Object.keys(counts) as Array<Problem["kind"]>).reduce((s, k) => s + counts[k] * weight[k], 0);
  const size = Math.max(4, boxes.length);
  const score = Math.max(0, Math.round(100 - (penalty / size) * 12));
  return { score, shapes: boxes.length, arrows: arrows.length, counts, problems };
}

/** One line for reports: "layout 82/100 — 2 overlap, 1 throughBox". */
export function describeQuality(q: Quality): string {
  const bits = (Object.keys(q.counts) as Array<Problem["kind"]>).filter((k) => q.counts[k]).map((k) => `${q.counts[k]} ${k}`);
  return `layout ${q.score}/100 (${q.shapes} shapes, ${q.arrows} arrows)${bits.length ? ` — ${bits.join(", ")}` : " — clean"}`;
}
