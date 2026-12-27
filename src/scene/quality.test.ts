import { describe, expect, it } from "vitest";
import { describeQuality, measureLayout, type QEl } from "./quality";

const box = (id: string, x: number, y: number, w = 180, h = 80): QEl => ({ id, type: "rectangle", x, y, width: w, height: h });
const arrow = (id: string, from: QEl, to: QEl): QEl => {
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  return { id, type: "arrow", x: x1, y: y1, width: x2 - x1, height: y2 - y1, points: [[0, 0], [x2 - x1, y2 - y1]], startBinding: { elementId: from.id }, endBinding: { elementId: to.id } };
};

describe("measureLayout", () => {
  it("a tidy left-to-right chain is clean", () => {
    const a = box("a", 0, 0);
    const b = box("b", 400, 0);
    const c = box("c", 800, 0);
    const q = measureLayout([a, b, c, arrow("1", a, b), arrow("2", b, c)]);
    expect(q.score).toBe(100);
    expect(describeQuality(q)).toContain("clean");
  });
  it("finds overlapping shapes but allows a child inside its container", () => {
    const outer = box("o", 0, 0, 400, 300);
    const inner = box("i", 20, 20, 140, 44);
    expect(measureLayout([outer, inner]).counts.overlap).toBe(0);
    expect(measureLayout([box("a", 0, 0), box("b", 100, 20)]).counts.overlap).toBe(1);
  });
  it("finds an arrow that runs through a shape that is not one of its ends", () => {
    const a = box("a", 0, 0);
    const b = box("b", 800, 0);
    const mid = box("m", 350, -10, 180, 100);
    const q = measureLayout([a, b, mid, arrow("1", a, b)]);
    expect(q.counts.throughBox).toBe(1);
    expect(q.problems.find((p) => p.kind === "throughBox")!.ids).toEqual(["1", "m"]);
  });
  it("finds crossing arrows, but not arrows that meet at one shape", () => {
    const a = box("a", 0, 0);
    const b = box("b", 600, 300);
    const c = box("c", 0, 300);
    const d = box("d", 600, 0);
    expect(measureLayout([a, b, c, d, arrow("1", a, b), arrow("2", c, d)]).counts.crossing).toBe(1);
    const t = box("t", 600, 0);
    const x = box("x", 0, 0);
    const y = box("y", 0, 200);
    expect(measureLayout([t, x, y, arrow("1", x, t), arrow("2", y, t)]).counts.crossing).toBe(0);
  });
  it("flags cramped and slightly misaligned neighbours", () => {
    expect(measureLayout([box("a", 0, 0), box("b", 200, 0)]).counts.cramped).toBe(1);
    expect(measureLayout([box("a", 0, 0), box("b", 400, 12)]).counts.misaligned).toBe(1);
    expect(measureLayout([box("a", 0, 0), box("b", 400, 0)]).counts.misaligned).toBe(0);
  });
  it("flags arrows with a loose end", () => {
    const a = box("a", 0, 0);
    const loose: QEl = { id: "l", type: "arrow", x: 200, y: 40, width: 100, height: 0, points: [[0, 0], [100, 0]], startBinding: { elementId: "a" }, endBinding: null };
    expect(measureLayout([a, loose]).counts.loose).toBe(1);
  });
  it("ignores deleted elements and labels bound to shapes", () => {
    const a = box("a", 0, 0);
    const ghost = { ...box("g", 10, 10), isDeleted: true };
    const label: QEl = { id: "t", type: "text", x: 10, y: 10, width: 50, height: 20, containerId: "a" };
    expect(measureLayout([a, ghost, label]).counts.overlap).toBe(0);
  });
});
