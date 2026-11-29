// Pure formatter for the canvas summary (no Excalidraw imports, so it is unit-testable).
import { colorName, type SceneNode } from "../commands/resolve";


/** Pure formatter (unit-tested). */
export function summarizeNodes(nodes: SceneNode[], selectedIds: string[]): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const ref = (id: string | undefined) => {
    const n = id ? byId.get(id) : undefined;
    return n?.handle !== undefined ? `#${n.handle}` : null;
  };

  const shapes = nodes.filter((n) => n.handle !== undefined);
  const rows = shapes.map((n) => {
    const head = `#${n.handle}`;
    const kind = n.kind === "other" ? "element" : n.kind;
    const label = n.label ? JSON.stringify(n.label.replace(/\s+/g, " ").trim()) : "";
    const extras: string[] = [];
    const inside = ref(n.inside);
    if (inside) extras.push(`inside ${inside}`);
    const fill = n.kind !== "text" ? colorName(n.fill) : undefined;
    if (fill && fill !== "white") extras.push(`fill=${fill}`);
    const stroke = colorName(n.stroke);
    if (stroke && stroke !== "black") extras.push(`${n.kind === "text" ? "color" : "stroke"}=${stroke}`);
    const geom = `x=${Math.round(n.x)} y=${Math.round(n.y)} w=${Math.round(n.w)} h=${Math.round(n.h)}`;
    return { head, kind, label, geom, extras };
  });

  // Align columns for readability (the model doesn't need it, people reading the panel do).
  const w1 = Math.max(0, ...rows.map((r) => r.head.length));
  const w2 = Math.max(0, ...rows.map((r) => `${r.kind} ${r.label}`.length));
  const w3 = Math.max(0, ...rows.map((r) => r.geom.length));
  const lines = rows.map((r) =>
    [r.head.padEnd(w1), `${r.kind} ${r.label}`.padEnd(w2), r.extras.length ? r.geom.padEnd(w3) : r.geom, ...r.extras].join("  ").trimEnd(),
  );

  for (const a of nodes.filter((n) => n.kind === "arrow")) {
    const from = ref(a.start);
    const to = ref(a.end);
    if (!from && !to) continue; // free-floating lines carry no meaning for commands
    let line = `arrow ${from ?? "(loose end)"} -> ${to ?? "(loose end)"}`;
    if (a.label) line += `   label ${JSON.stringify(a.label)}`;
    lines.push(line);
  }

  const sel = selectedIds.map((id) => ref(id)).filter(Boolean);
  lines.push(`selected: ${sel.length ? sel.join(", ") : "none"}`);

  return lines; // no cap: the model sees the whole canvas
}
