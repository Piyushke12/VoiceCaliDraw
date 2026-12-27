// Two arrows between the same pair of shapes (A→B and B→A) are drawn side by side on "lanes".
// Excalidraw only knows "aim at the centre", so when you drag a shape it recomputes bound arrows centre to centre
// and the two arrows land on top of each other. After a drag/resize/rotate has finished, this puts them back.
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { arrowStyleOf, endpoints, shapeArrow } from "./geometry";

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const L = (e: ExcalidrawElement) => e as unknown as Loose;

const laneOf = (e: ExcalidrawElement) => Number((e.customData as { lane?: number } | undefined)?.lane ?? 0);
const isLaneArrow = (e: ExcalidrawElement) => !e.isDeleted && e.type === "arrow" && laneOf(e) !== 0 && !!L(e).startBinding && !!L(e).endBinding;

const same = (a: ExcalidrawElement, b: Loose) => {
  const pa = L(a).points as [number, number][];
  const pb = b.points as [number, number][];
  return Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && pa.length === pb.length && pa.every((p, i) => Math.abs(p[0] - pb[i][0]) <= 0.5 && Math.abs(p[1] - pb[i][1]) <= 0.5);
};

/** Same bump as Excalidraw's own element updates, so the change is noticed and saved. */
const touched = (e: ExcalidrawElement, patch: Loose) =>
  ({ ...e, ...patch, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() }) as ExcalidrawElement;

/**
 * Puts every laned arrow (and its label) back on its lane. Returns the new element list,
 * or null when nothing needs to move (so callers can skip a scene update and can't loop).
 */
export function relaneArrows(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const patches = new Map<string, Loose>();
  for (const ar of elements) {
    if (!isLaneArrow(ar)) continue;
    const s = byId.get(L(ar).startBinding.elementId);
    const t = byId.get(L(ar).endBinding.elementId);
    if (!s || !t || s.isDeleted || t.isDeleted) continue;
    const style = arrowStyleOf(ar as never);
    // both arrows of a pair use the larger of their two labels, so they sit symmetrically
    let pairSize: { w: number; h: number } | undefined;
    for (const other of elements) {
      if (other.isDeleted || other.type !== "arrow") continue;
      const ends = [L(other).startBinding?.elementId, L(other).endBinding?.elementId];
      if (!ends.includes(s.id) || !ends.includes(t.id)) continue;
      const tx = elements.find((e) => !e.isDeleted && e.type === "text" && L(e).containerId === other.id);
      if (tx) pairSize = { w: Math.max(pairSize?.w ?? 0, tx.width), h: Math.max(pairSize?.h ?? 0, tx.height) };
    }
    const [start, end] = endpoints(s, t, laneOf(ar), style, pairSize);
    const patch = shapeArrow(start, end, style);
    if (same(ar, patch)) continue;
    patches.set(ar.id, patch);
    // the arrow's label stays centred on it
    const label = elements.find((e) => !e.isDeleted && e.type === "text" && L(e).containerId === ar.id);
    if (label) {
      const pts = patch.points as [number, number][];
      const mid: [number, number] =
        pts.length === 2
          ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2]
          : pts.length % 2 === 1
            ? pts[(pts.length - 1) / 2]
            : [(pts[pts.length / 2 - 1][0] + pts[pts.length / 2][0]) / 2, (pts[pts.length / 2 - 1][1] + pts[pts.length / 2][1]) / 2];
      patches.set(label.id, { x: patch.x + mid[0] - label.width / 2, y: patch.y + mid[1] - label.height / 2 });
    }
  }
  if (!patches.size) return null;
  return elements.map((e) => (patches.has(e.id) ? touched(e, patches.get(e.id)!) : e));
}
