// Pure layered layout (no Excalidraw): where each box of a diagram goes. Used by tidy and untangle.
//
// What a hand-tidied architecture diagram looks like, and what this does about it:
//  - the main flow runs left to right in columns (layered layout);
//  - boxes that follow each other 1:1 sit on the same line, so their arrows are straight;
//  - data stores (databases, caches) that only receive arrows hang directly beneath the service that uses them,
//    off the main flow, with a short vertical arrow, instead of becoming one more stage of the flow;
//  - even gaps, no arrow through a box or across another arrow (dagre's ordering).
import dagre from "@dagrejs/dagre";

export interface GNode {
  id: string;
  w: number;
  h: number;
  /** A data store (database, cache, storage): hangs beneath its user when nothing flows on from it. */
  store?: boolean;
}

export interface LayoutOptions {
  /** Horizontal space between columns. */
  columnGap?: number;
  /** Vertical space between boxes of one column. */
  rowGap?: number;
  /** Space between a service and the stores hung beneath it. */
  hangGap?: number;
}

export interface Placed {
  id: string;
  /** Top-left corner. */
  x: number;
  y: number;
}

export function layoutGraph(nodes: GNode[], edges: Array<[string, string]>, opts: LayoutOptions = {}): Placed[] {
  const columnGap = opts.columnGap ?? 150;
  const rowGap = opts.rowGap ?? 50;
  const hangGap = opts.hangGap ?? 70;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const es = edges.filter(([a, b]) => a !== b && byId.has(a) && byId.has(b));
  const outs = new Map<string, string[]>();
  const ins = new Map<string, string[]>();
  for (const n of nodes) {
    outs.set(n.id, []);
    ins.set(n.id, []);
  }
  for (const [a, b] of es) {
    if (!outs.get(a)!.includes(b)) outs.get(a)!.push(b);
    if (!ins.get(b)!.includes(a)) ins.get(b)!.push(a);
  }

  // Stores that only receive arrows hang beneath their first user; the user must not be a hanging store itself.
  const hung = new Map<string, string[]>(); // parent → stores
  const hangingIds = new Set<string>();
  for (const n of nodes) {
    if (!n.store || outs.get(n.id)!.length || !ins.get(n.id)!.length) continue;
    const parent = ins.get(n.id)!.find((p) => !byId.get(p)!.store || outs.get(p)!.length) ?? null;
    if (!parent) continue;
    // a parent whose only successor is this store is the end of a chain: keep the store in the flow
    if (outs.get(parent)!.length < 2 && !ins.get(parent)!.length) continue;
    hangingIds.add(n.id);
    hung.set(parent, [...(hung.get(parent) ?? []), n.id]);
  }

  // Layered layout of the main flow. A box with stores beneath is made taller on both sides so the row keeps room for them
  // while the box itself stays centred (its arrows stay level).
  const flow = nodes.filter((n) => !hangingIds.has(n.id));
  const hasLabels = false;
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: rowGap, ranksep: columnGap, marginx: 0, marginy: 0, acyclicer: "greedy" });
  g.setDefaultEdgeLabel(() => ({}));
  const hangW = (id: string) => {
    const s = (hung.get(id) ?? []).map((x) => byId.get(x)!);
    return s.length ? s.reduce((a, b) => a + b.w, 0) + (s.length - 1) * 30 : 0;
  };
  const hangH = (id: string) => Math.max(0, ...(hung.get(id) ?? []).map((x) => byId.get(x)!.h));
  for (const n of flow) {
    const extra = hung.has(n.id) ? 2 * (hangGap + hangH(n.id)) : 0;
    g.setNode(n.id, { width: Math.max(n.w, hangW(n.id)), height: n.h + extra });
  }
  void hasLabels;
  for (const [a, b] of es) if (g.hasNode(a) && g.hasNode(b)) g.setEdge(a, b);
  dagre.layout(g);

  // centres of the flow boxes
  const cx = new Map<string, number>();
  const cy = new Map<string, number>();
  for (const n of flow) {
    const p = g.node(n.id) as { x: number; y: number };
    cx.set(n.id, p.x);
    cy.set(n.id, p.y);
  }

  // Straighten: a box that is the only successor of a box with a single successor goes on the same line.
  const column = (id: string) => Math.round(cx.get(id)!);
  const cols = [...new Set(flow.map((n) => column(n.id)))].sort((a, b) => a - b);
  const reserved = (n: GNode) => n.h + (hung.has(n.id) ? 2 * (hangGap + hangH(n.id)) : 0);
  for (const c of cols) {
    for (const n of flow.filter((m) => column(m.id) === c)) {
      const preds = ins.get(n.id)!.filter((p) => !hangingIds.has(p) && cy.has(p));
      if (preds.length !== 1 || outs.get(preds[0])!.filter((s) => !hangingIds.has(s)).length !== 1) continue;
      const want = cy.get(preds[0])!;
      const half = reserved(n) / 2;
      const clash = flow.some((m) => m.id !== n.id && column(m.id) === c && Math.abs(cy.get(m.id)! - want) < reserved(m) / 2 + half + rowGap - 1);
      if (!clash) cy.set(n.id, want);
    }
  }

  const out: Placed[] = flow.map((n) => ({ id: n.id, x: cx.get(n.id)! - n.w / 2, y: cy.get(n.id)! - n.h / 2 }));
  // hang the stores beneath their user, side by side, centred under it
  for (const [parent, ids] of hung) {
    const p = byId.get(parent)!;
    const total = hangW(parent);
    let x = cx.get(parent)! - total / 2;
    const top = cy.get(parent)! + p.h / 2 + hangGap;
    for (const id of ids) {
      const s = byId.get(id)!;
      out.push({ id, x, y: top });
      x += s.w + 30;
    }
  }
  return out;
}
