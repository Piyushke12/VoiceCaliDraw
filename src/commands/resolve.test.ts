import { describe, expect, it } from "vitest";
import { colorName, labelScore, resolve, type SceneNode } from "./resolve";

const node = (p: Partial<SceneNode> & { id: string }): SceneNode => ({
  kind: "rectangle",
  label: "",
  fill: "transparent",
  stroke: "#1e1e1e",
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  order: 0,
  ...p,
});

const nodes: SceneNode[] = [
  node({ id: "a", handle: 1, kind: "ellipse", label: "Start", order: 0 }),
  node({ id: "b", handle: 2, label: "Login", fill: "#a5d8ff", order: 1 }),
  node({ id: "c", handle: 3, kind: "diamond", label: "Valid?", fill: "#ffec99", order: 2 }),
  node({ id: "d", handle: 4, label: "Dashboard", fill: "#b2f2bb", order: 3 }),
  node({ id: "e", handle: 5, label: "Error", fill: "#ffc9c9", order: 4 }),
  node({ id: "f", kind: "arrow", order: 5 }),
];
const ctx = { nodes, selected: [] as string[], recent: ["a", "b"] };
const ids = (r: ReturnType<typeof resolve>) => (r.status === "ok" ? r.nodes.map((n) => n.id) : r.status);

describe("resolve", () => {
  it("handles", () => {
    expect(ids(resolve({ kind: "handle", n: 3 }, ctx))).toEqual(["c"]);
    expect(resolve({ kind: "handle", n: 9 }, ctx).status).toBe("none");
  });
  it("labels, fuzzy labels, colours, shapes", () => {
    expect(ids(resolve({ kind: "desc", label: "login" }, ctx))).toEqual(["b"]);
    expect(ids(resolve({ kind: "desc", label: "log in" }, ctx))).toEqual(["b"]);
    expect(ids(resolve({ kind: "desc", label: "dash board" }, ctx))).toEqual(["d"]);
    expect(ids(resolve({ kind: "desc", color: "red" }, ctx))).toEqual(["e"]);
    expect(ids(resolve({ kind: "desc", shape: "diamond" }, ctx))).toEqual(["c"]);
  });
  it("asks when several boxes match", () => {
    const r = resolve({ kind: "desc", shape: "rectangle" }, ctx);
    expect(r.status).toBe("ambiguous");
  });
  it("prefers the selected candidate", () => {
    expect(ids(resolve({ kind: "desc", shape: "rectangle" }, { ...ctx, selected: ["d"] }))).toEqual(["d"]);
  });
  it("pronouns use selection, then recent", () => {
    expect(ids(resolve({ kind: "pronoun", plural: false }, ctx))).toEqual(["b"]);
    expect(ids(resolve({ kind: "pronoun", plural: false }, { ...ctx, selected: ["e"] }))).toEqual(["e"]);
    expect(ids(resolve({ kind: "pronoun", plural: true }, ctx))).toEqual(["a", "b"]);
  });
  it("'it' skips a just-drawn arrow when a shape is meant", () => {
    const afterConnect = { ...ctx, selected: ["f"], recent: ["a", "b", "f"] };
    expect(ids(resolve({ kind: "pronoun", plural: false }, { ...afterConnect, preferShapes: true }))).toEqual(["b"]);
    expect(ids(resolve({ kind: "pronoun", plural: false }, afterConnect))).toEqual(["f"]);
  });
  it("ordinals", () => {
    expect(ids(resolve({ kind: "desc", shape: "rectangle", ordinal: "last" }, ctx))).toEqual(["e"]);
  });
  it("lists fall back to one label", () => {
    const withTnc = { ...ctx, nodes: [...nodes, node({ id: "g", handle: 6, label: "Terms and conditions", order: 6 })] };
    const r = resolve(
      { kind: "list", items: [{ kind: "desc", label: "terms" }, { kind: "desc", label: "conditions" }], raw: "terms and conditions" },
      withTnc,
    );
    expect(ids(r)).toEqual(["g"]);
  });
  it("overrides from a clarification answer", () => {
    const ref = { kind: "desc" as const, shape: "rectangle" as const };
    expect(ids(resolve(ref, { ...ctx, overrides: new Map([[ref, [4]]]) }))).toEqual(["d"]);
  });
});

describe("arrows between shapes", () => {
  const withArrows = {
    ...ctx,
    nodes: [...nodes.filter((n) => n.id !== "f"), node({ id: "ar1", kind: "arrow", start: "d", end: "b", label: "", order: 9 })],
  };
  it("finds the arrow in either direction", () => {
    expect(ids(resolve({ kind: "between", from: { kind: "handle", n: 4 }, to: { kind: "handle", n: 2 } }, withArrows))).toEqual(["ar1"]);
    expect(ids(resolve({ kind: "between", from: { kind: "handle", n: 2 }, to: { kind: "handle", n: 4 } }, withArrows))).toEqual(["ar1"]);
  });
  it("explains when there is none", () => {
    expect(resolve({ kind: "between", from: { kind: "handle", n: 1 }, to: { kind: "handle", n: 5 } }, withArrows).status).toBe("none");
  });
});

describe("helpers", () => {
  it("labelScore", () => {
    expect(labelScore("login", "Login")).toBe(1);
    expect(labelScore("error", "Login")).toBeLessThan(0.6);
  });
  it("colorName", () => {
    expect(colorName("#ffc9c9")).toBe("red");
    expect(colorName("#e03131")).toBe("red");
    expect(colorName("#1e1e1e")).toBe("black");
    expect(colorName("transparent")).toBeUndefined();
  });
});
