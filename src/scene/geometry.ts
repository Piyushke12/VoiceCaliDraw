// Pure arrow geometry (no Excalidraw runtime, so it can be unit-tested in Node).
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

type El = ExcalidrawElement;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

export type ArrowStyle = "straight" | "curved" | "elbow";
export const ARROW_GAP = 6;
/** Excalidraw's ROUNDNESS.PROPORTIONAL_RADIUS (a constant of the file format). */
const PROPORTIONAL_RADIUS = 2;

export const center = (el: El): [number, number] => [el.x + el.width / 2, el.y + el.height / 2];

/** Point on the element's outline in the direction of `toward`, pushed out by the arrow gap. */
export function edgePoint(el: El, toward: [number, number]): [number, number] {
  const [cx, cy] = center(el);
  let dx = toward[0] - cx;
  let dy = toward[1] - cy;
  if (dx === 0 && dy === 0) dx = 1;
  const hw = el.width / 2;
  const hh = el.height / 2;
  let t: number;
  if (el.type === "ellipse") t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
  else if (el.type === "diamond") t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else t = Math.min(hw / Math.abs(dx || 1e-9), hh / Math.abs(dy || 1e-9));
  const len = Math.hypot(dx, dy);
  dx /= len;
  dy /= len;
  const r = t * len + ARROW_GAP;
  return [cx + dx * r, cy + dy * r];
}

const LANE_MIN = 26;
const CORNER_INSET = 10; // lanes stay this far inside the shapes' corners

export interface LabelSize {
  w: number;
  h: number;
}

/** Rough size of an arrow label before it exists (Excalidraw's hand-drawn font at the label font size). */
export const estimateLabel = (text: string | undefined, fontSize = 18): LabelSize | undefined =>
  text ? { w: text.length * fontSize * 0.6 + 8, h: fontSize * 1.25 } : undefined;

/**
 * How far each of the two lanes sits from the centre line. Wide enough that the two arrows' labels
 * don't overlap (labels are wider than tall, so up/down arrows need more room than side-to-side ones),
 * but never past the shapes' corners.
 */
function laneOffset(a: El, b: El, dx: number, dy: number, label?: LabelSize): number {
  const len = Math.hypot(dx, dy) || 1;
  const nx = Math.abs(dy / len); // the sideways direction
  const ny = Math.abs(dx / len);
  const reach = (el: El) => (el.width / 2) * nx + (el.height / 2) * ny; // how far the shape extends sideways
  const cap = Math.min(reach(a), reach(b)) - CORNER_INSET;
  const want = label ? (label.w * nx + label.h * ny) / 2 + 8 : LANE_MIN;
  return Math.min(Math.max(want, LANE_MIN), Math.max(cap, 14));
}

export const arrowStyleOf = (ar: El): ArrowStyle => ((ar.customData as { arrowStyle?: ArrowStyle } | undefined)?.arrowStyle ?? "straight");

/** Points, size and roundness for an arrow from `start` to `end` in the given style. */
export function shapeArrow(start: [number, number], end: [number, number], style: ArrowStyle): Loose {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  let points: [number, number][];
  let roundness: Loose | null = null;
  if (style === "curved") {
    const len = Math.hypot(dx, dy) || 1;
    const bow = Math.min(80, len * 0.18);
    points = [
      [0, 0],
      [dx / 2 + (-dy / len) * bow, dy / 2 + (dx / len) * bow],
      [dx, dy],
    ];
    roundness = { type: PROPORTIONAL_RADIUS };
  } else if (style === "elbow") {
    points = Math.abs(dx) >= Math.abs(dy)
      ? [
          [0, 0],
          [dx / 2, 0],
          [dx / 2, dy],
          [dx, dy],
        ]
      : [
          [0, 0],
          [0, dy / 2],
          [dx, dy / 2],
          [dx, dy],
        ];
  } else {
    points = [
      [0, 0],
      [dx, dy],
    ];
  }
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x: start[0], y: start[1], points, roundness, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/**
 * Arrow endpoints on the two outlines. `lane` shifts the arrow sideways (to its
 * own left) so that A→B and B→A, both on lane 1, end up side by side.
 */
export function endpoints(a: El, b: El, lane = 0, style: ArrowStyle = "straight", label?: LabelSize): [[number, number], [number, number]] {
  let s: [number, number];
  let e: [number, number];
  if (style === "elbow") {
    // Elbow arrows leave and enter through the sides facing each other
    const [acx, acy] = center(a);
    const [bcx, bcy] = center(b);
    const horizontal = Math.abs(bcx - acx) >= Math.abs(bcy - acy);
    s = horizontal ? edgePoint(a, [acx + Math.sign(bcx - acx || 1) * 1e4, acy]) : edgePoint(a, [acx, acy + Math.sign(bcy - acy || 1) * 1e4]);
    e = horizontal ? edgePoint(b, [bcx - Math.sign(bcx - acx || 1) * 1e4, bcy]) : edgePoint(b, [bcx, bcy - Math.sign(bcy - acy || 1) * 1e4]);
  } else {
    s = edgePoint(a, center(b));
    e = edgePoint(b, center(a));
  }
  if (!lane) return [s, e];
  const dx = e[0] - s[0];
  const dy = e[1] - s[1];
  const len = Math.hypot(dx, dy) || 1;
  const off = laneOffset(a, b, dx, dy, label);
  const nx = (-dy / len) * off * lane;
  const ny = (dx / len) * off * lane;
  return [
    [s[0] + nx, s[1] + ny],
    [e[0] + nx, e[1] + ny],
  ];
}
