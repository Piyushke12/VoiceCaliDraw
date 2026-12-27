import { describe, expect, it } from "vitest";
import { layoutGraph, type GNode } from "./layoutGraph";

// The notification diagram as hand-tidied by the user: Client → Server → three queues → three workers, Postgres under Server.
const nodes: GNode[] = [
  { id: "client", w: 140, h: 110 },
  { id: "server", w: 140, h: 110 },
  { id: "emailQ", w: 140, h: 110 },
  { id: "smsQ", w: 140, h: 110 },
  { id: "pushQ", w: 140, h: 110 },
  { id: "emailW", w: 180, h: 100 },
  { id: "smsW", w: 186, h: 100 },
  { id: "pushW", w: 180, h: 162 },
  { id: "pg", w: 140, h: 110, store: true },
];
const edges: Array<[string, string]> = [
  ["client", "server"],
  ["server", "emailQ"],
  ["server", "smsQ"],
  ["server", "pushQ"],
  ["emailQ", "emailW"],
  ["smsQ", "smsW"],
  ["pushQ", "pushW"],
  ["server", "pg"],
];
const at = (ps: ReturnType<typeof layoutGraph>, id: string) => {
  const p = ps.find((x) => x.id === id)!;
  const n = nodes.find((x) => x.id === id)!;
  return { ...p, w: n.w, h: n.h, cx: p.x + n.w / 2, cy: p.y + n.h / 2 };
};

describe("layoutGraph", () => {
  const ps = layoutGraph(nodes, edges);
  it("runs the flow left to right in columns", () => {
    expect(at(ps, "client").cx).toBeLessThan(at(ps, "server").cx);
    expect(at(ps, "server").cx).toBeLessThan(at(ps, "smsQ").cx);
    expect(at(ps, "smsQ").cx).toBeLessThan(at(ps, "smsW").cx);
    expect(Math.abs(at(ps, "emailQ").cx - at(ps, "pushQ").cx)).toBeLessThan(2);
  });
  it("puts a client and its server on one line", () => {
    expect(Math.abs(at(ps, "client").cy - at(ps, "server").cy)).toBeLessThan(2);
  });
  it("keeps queue → worker arrows level", () => {
    for (const k of ["email", "sms", "push"]) expect(Math.abs(at(ps, `${k}Q`).cy - at(ps, `${k}W`).cy)).toBeLessThan(2);
  });
  it("hangs the database directly under the server, off the flow", () => {
    const s = at(ps, "server");
    const d = at(ps, "pg");
    expect(Math.abs(d.cx - s.cx)).toBeLessThan(2);
    expect(d.y).toBeGreaterThan(s.y + s.h);
    // and not in the queues' column
    expect(Math.abs(d.cx - at(ps, "smsQ").cx)).toBeGreaterThan(100);
  });
  it("never overlaps boxes", () => {
    for (const a of ps) for (const b of ps) {
      if (a.id >= b.id) continue;
      const A = at(ps, a.id), B = at(ps, b.id);
      expect(A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h, `${a.id} overlaps ${b.id}`).toBe(false);
    }
  });
  it("keeps a store that ends a chain in the flow, and handles a lone node", () => {
    const chain = layoutGraph([{ id: "a", w: 100, h: 60 }, { id: "db", w: 100, h: 60, store: true }], [["a", "db"]]);
    expect(chain.find((p) => p.id === "db")!.x).toBeGreaterThan(chain.find((p) => p.id === "a")!.x);
    expect(layoutGraph([{ id: "x", w: 10, h: 10 }], [])).toHaveLength(1);
  });
});
