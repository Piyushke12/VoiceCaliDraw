import { describe, expect, it } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { endpoints, shapeArrow } from "./geometry";
import { relaneArrows } from "./lanes";

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const box = (id: string, x: number, y: number): ExcalidrawElement =>
  ({ id, type: "rectangle", x, y, width: 180, height: 80, isDeleted: false, version: 1, versionNonce: 1, boundElements: [] }) as unknown as ExcalidrawElement;

/** An arrow A→B as the app draws it: on its lane, bound to both shapes. */
function arrow(id: string, a: ExcalidrawElement, b: ExcalidrawElement, lane: number): ExcalidrawElement {
  const [s, e] = endpoints(a, b, lane);
  return {
    id, type: "arrow", isDeleted: false, version: 1, versionNonce: 1, ...shapeArrow(s, e, "straight"),
    startBinding: { elementId: a.id, focus: 0, gap: 6 }, endBinding: { elementId: b.id, focus: 0, gap: 6 },
    customData: lane ? { lane } : undefined, boundElements: [],
  } as unknown as ExcalidrawElement;
}
const label = (id: string, container: string, ar: ExcalidrawElement): ExcalidrawElement => {
  const p = (ar as unknown as Loose).points as [number, number][];
  return { id, type: "text", containerId: container, isDeleted: false, version: 1, versionNonce: 1, width: 30, height: 20, x: ar.x + p[1][0] / 2 - 15, y: ar.y + p[1][1] / 2 - 10 } as unknown as ExcalidrawElement;
};
const ends = (e: ExcalidrawElement) => {
  const p = (e as unknown as Loose).points as [number, number][];
  return { s: [e.x + p[0][0], e.y + p[0][1]], e: [e.x + p[p.length - 1][0], e.y + p[p.length - 1][1]] };
};

/** What Excalidraw does when a bound shape is dragged: arrows re-aimed centre to centre, lanes lost. */
function excalidrawRecomputes(elements: ExcalidrawElement[], ids: string[]): ExcalidrawElement[] {
  const by = new Map(elements.map((e) => [e.id, e]));
  return elements.map((e) => {
    if (!ids.includes(e.id)) return e;
    const a = by.get((e as unknown as Loose).startBinding.elementId)!;
    const b = by.get((e as unknown as Loose).endBinding.elementId)!;
    const [sx, sy] = [a.x + a.width / 2, a.y + a.height / 2];
    const [tx, ty] = [b.x + b.width / 2, b.y + b.height / 2];
    return { ...e, x: sx, y: sy, points: [[0, 0], [tx - sx, ty - sy]] } as unknown as ExcalidrawElement;
  });
}

function twoWay() {
  const a = box("A", 0, 0);
  const b = box("B", 400, 0);
  const ab = arrow("ab", a, b, 1);
  const ba = arrow("ba", b, a, 1);
  return { a, b, ab, ba, all: [a, b, ab, ba, label("l1", "ab", ab), label("l2", "ba", ba)] };
}

describe("relaneArrows", () => {
  it("draws A→B and B→A on separate lanes to begin with", () => {
    const { ab, ba } = twoWay();
    expect(Math.abs(ends(ab).s[1] - ends(ba).e[1])).toBeGreaterThan(20);
  });

  it("restores the lanes after a shape was moved and Excalidraw collapsed both arrows onto the centre line", () => {
    const { all } = twoWay();
    const moved = all.map((e) => (e.id === "A" ? ({ ...e, x: 50, y: 120 } as ExcalidrawElement) : e));
    const collapsed = excalidrawRecomputes(moved, ["ab", "ba"]);
    const c1 = ends(collapsed.find((e) => e.id === "ab")!);
    const c2 = ends(collapsed.find((e) => e.id === "ba")!);
    expect(Math.hypot(c1.s[0] - c2.e[0], c1.s[1] - c2.e[1])).toBeLessThan(1); // the bug: one on top of the other

    const fixed = relaneArrows(collapsed)!;
    expect(fixed).not.toBeNull();
    const f1 = ends(fixed.find((e) => e.id === "ab")!);
    const f2 = ends(fixed.find((e) => e.id === "ba")!);
    expect(Math.hypot(f1.s[0] - f2.e[0], f1.s[1] - f2.e[1])).toBeGreaterThan(20);
    // the arrows still start at A / end at B (within the shapes' outlines region), and versions were bumped so it gets saved
    expect(fixed.find((e) => e.id === "ab")!.version).toBeGreaterThan(1);
  });

  it("keeps the arrow labels centred on their arrows", () => {
    const { all } = twoWay();
    const moved = excalidrawRecomputes(all.map((e) => (e.id === "B" ? ({ ...e, x: 300, y: 250 } as ExcalidrawElement) : e)), ["ab", "ba"]);
    const fixed = relaneArrows(moved)!;
    const ar = fixed.find((e) => e.id === "ab")!;
    const l = fixed.find((e) => e.id === "l1")!;
    const p = (ar as unknown as Loose).points as [number, number][];
    expect(l.x + l.width / 2).toBeCloseTo(ar.x + p[1][0] / 2, 3);
    expect(l.y + l.height / 2).toBeCloseTo(ar.y + p[1][1] / 2, 3);
  });

  it("does nothing when the arrows are already on their lanes (so it can't loop)", () => {
    expect(relaneArrows(twoWay().all)).toBeNull();
  });

  it("ignores single arrows and scenes without arrows", () => {
    const a = box("A", 0, 0);
    const b = box("B", 400, 0);
    expect(relaneArrows([a, b, arrow("x", a, b, 0)])).toBeNull();
    expect(relaneArrows([a, b])).toBeNull();
    expect(relaneArrows([])).toBeNull();
  });

  it("spaces up/down two-way arrows wider than their labels, but inside the boxes' corners", () => {
    const a = box("A", 0, 0);
    const b = box("B", 0, 300);
    const label = { w: 110, h: 22 };
    const [s1, e1] = endpoints(a, b, 1, "straight", label);
    const [s2] = endpoints(b, a, 1, "straight", label);
    const gap = Math.abs(s1[0] - s2[0]); // the arrows run vertically, so the gap is horizontal
    expect(gap).toBeGreaterThanOrEqual(110);
    expect(Math.abs(s1[0] - 90)).toBeLessThanOrEqual(90 - 10 + 0.001); // box is 180 wide: stays inside the corners
    expect(e1[1]).toBeGreaterThan(a.y + a.height);
  });
});
