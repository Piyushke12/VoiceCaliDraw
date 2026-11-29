import { convertToExcalidrawElements, FONT_FAMILY, ROUNDNESS } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { SceneNode } from "../commands/resolve";
import { PALETTE } from "../nlu/lexicon";
import type { BoxKind, PropPatch, ShapeKind, StylePatch, TargetKind } from "../nlu/types";
import { HandleRegistry, isNameable } from "./handles";

export type El = ExcalidrawElement;
// Excalidraw elements are readonly unions; ops below read type-specific fields loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
const L = (el: El) => el as unknown as Loose;

const rand = () => Math.floor(Math.random() * 2 ** 31);

/** Immutable update in Excalidraw's style: new object, bumped version. */
export function bump(el: El, patch: Loose): El {
  return { ...el, ...patch, version: el.version + 1, versionNonce: rand(), updated: Date.now() } as El;
}

export const SIZES: Record<ShapeKind, { w: number; h: number }> = {
  rectangle: { w: 180, h: 80 },
  ellipse: { w: 170, h: 90 },
  diamond: { w: 170, h: 120 },
  text: { w: 0, h: 0 },
  arrow: { w: 200, h: 0 },
  line: { w: 200, h: 0 },
  frame: { w: 480, h: 320 },
};

/** Excalidraw's three font choices in the properties panel. */
export const FONTS = { hand: FONT_FAMILY.Excalifont, normal: FONT_FAMILY.Nunito, code: FONT_FAMILY["Comic Shanns"] } as const;

/** Palette name → Excalidraw colour; CSS colours pass through. */
export function resolveColor(c: string, role: "fill" | "stroke"): string {
  const k = c.trim().toLowerCase();
  if (k === "none" || k === "transparent") return "transparent";
  if (k in PALETTE) return PALETTE[k as keyof typeof PALETTE][role];
  return c.trim();
}

export type ArrowStyle = "straight" | "curved" | "elbow";

export interface TextOpts {
  fontSize?: number;
  fontFamily?: number;
  textAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle" | "bottom";
}

const STROKE_WIDTH = { thin: 1, regular: 2, thick: 4 } as const;
export const COMPACT_SIZE = { w: 140, h: 44 };

export const isContainerShape = (el: El) => !el.isDeleted && (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond" || el.type === "frame");

/** True when `inner` lies within `outer` (2px tolerance) and is smaller. */
export function containsBox(outer: El, inner: El): boolean {
  const t = 2;
  return (
    inner.width * inner.height < outer.width * outer.height &&
    inner.x >= outer.x - t &&
    inner.y >= outer.y - t &&
    inner.x + inner.width <= outer.x + outer.width + t &&
    inner.y + inner.height <= outer.y + outer.height + t
  );
}

function smallestContainer(el: El, containers: El[]): El | undefined {
  let best: El | undefined;
  for (const c of containers) {
    if (c.id === el.id || !containsBox(c, el)) continue;
    if (!best || c.width * c.height < best.width * best.height) best = c;
  }
  return best;
}
const ARROW_GAP = 6;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A mutable working copy of the scene for one utterance. Commands edit the
 * draft; the app applies `elements()` in a single updateScene call so the whole
 * utterance is one undo step.
 */
export class Draft {
  private map = new Map<string, El>();
  private order: string[] = [];
  readonly changed = new Set<string>();

  constructor(
    elements: readonly El[],
    readonly handles: HandleRegistry,
  ) {
    for (const el of elements) {
      this.map.set(el.id, el);
      this.order.push(el.id);
    }
    this.handles.sync(elements);
  }

  get(id: string): El | undefined {
    return this.map.get(id);
  }

  put(el: El) {
    if (!this.map.has(el.id)) this.order.push(el.id);
    this.map.set(el.id, el);
    this.changed.add(el.id);
  }

  elements(): El[] {
    return this.order.map((id) => this.map.get(id)!);
  }

  live(): El[] {
    return this.elements().filter((e) => !e.isDeleted);
  }

  boundText(containerId: string): El | undefined {
    return this.live().find((e) => e.type === "text" && L(e).containerId === containerId);
  }

  arrowsOf(id: string): El[] {
    return this.live().filter(
      (e) => (e.type === "arrow" || e.type === "line") && (L(e).startBinding?.elementId === id || L(e).endBinding?.elementId === id),
    );
  }

  /** The engine-agnostic index the resolver works on. */
  nodes(): SceneNode[] {
    this.handles.sync(this.elements());
    const out: SceneNode[] = [];
    const containers = this.live().filter(isContainerShape);
    this.elements().forEach((el, order) => {
      if (el.isDeleted) return;
      if (el.type === "text" && L(el).containerId) return;
      const kind = kindOf(el);
      const textEl = el.type === "text" ? el : this.boundText(el.id);
      const label = el.type === "frame" ? String(L(el).name ?? "") : textEl ? String(L(textEl).originalText ?? L(textEl).text ?? "") : "";
      out.push({
        id: el.id,
        kind,
        handle: isNameable(el) ? this.handles.get(el.id) : undefined,
        label,
        fill: el.backgroundColor,
        stroke: el.strokeColor,
        x: el.x,
        y: el.y,
        w: el.width,
        h: el.height,
        order,
        inside: kind === "arrow" ? undefined : smallestContainer(el, containers)?.id,
        start: L(el).startBinding?.elementId,
        end: L(el).endBinding?.elementId,
      });
    });
    return out;
  }

  /** Elements fully inside `id` (not counting its own label), outermost first. */
  childrenOf(id: string): El[] {
    const parent = this.get(id);
    if (!parent || !isContainerShape(parent)) return [];
    return this.live().filter(
      (e) => e.id !== id && e.type !== "arrow" && e.type !== "line" && !(e.type === "text" && L(e).containerId) && containsBox(parent, e),
    );
  }

  /** Moves a container's label to its top edge so children can sit below it. */
  labelToTop(id: string) {
    const el = this.get(id);
    const text = this.boundText(id);
    if (!el || !text) return;
    this.put(bump(text, { verticalAlign: "top", x: el.x + el.width / 2 - text.width / 2, y: el.y + 8 }));
  }

  /** Grows a container so its width/height are at least the given values (top-left fixed). */
  growTo(id: string, w: number, h: number) {
    const el = this.get(id);
    if (!el || (el.width >= w && el.height >= h)) return;
    this.put(bump(el, { width: Math.max(el.width, Math.round(w)), height: Math.max(el.height, Math.round(h)) }));
    const text = this.boundText(id);
    if (text && L(text).verticalAlign === "top") this.labelToTop(id);
    else this.centerBoundText(id);
    this.reroute([id]);
  }

  boxes(exclude: Set<string> = new Set()): Box[] {
    return this.live()
      .filter((e) => !exclude.has(e.id) && e.type !== "arrow" && e.type !== "line" && !(e.type === "text" && L(e).containerId))
      .map((e) => ({ x: e.x, y: e.y, w: e.width, h: e.height }));
  }

  // ───────────────────────── create ─────────────────────────

  /** Creates a shape at (0,0); returns its id. Position it afterwards with moveTo. */
  createShape(shape: ShapeKind, label: string | undefined, style: StylePatch | undefined, compact = false): string {
    const id = `vc-${rand().toString(36)}${Date.now().toString(36)}`;
    const handle = this.handles.assign(id);
    let skeleton: Loose;
    if (shape === "text") {
      skeleton = { type: "text", id, x: 0, y: 0, text: label || "Text", fontSize: compact ? 18 : 24, strokeColor: "#1e1e1e" };
    } else if (shape === "arrow" || shape === "line") {
      skeleton = {
        type: shape,
        id,
        x: 0,
        y: 0,
        width: SIZES[shape].w,
        height: 0,
        points: [
          [0, 0],
          [SIZES[shape].w, 0],
        ],
        strokeColor: "#1e1e1e",
        strokeWidth: shape === "arrow" ? 3 : 2,
        roughness: 1,
        ...(shape === "arrow" ? { endArrowhead: "arrow" } : {}),
        ...(label && shape === "arrow" ? { label: { text: label, fontSize: 18 } } : {}),
      };
    } else if (shape === "frame") {
      skeleton = { type: "frame", id, x: 0, y: 0, width: SIZES.frame.w, height: SIZES.frame.h, name: label || null, children: [] };
    } else {
      const size = compact ? COMPACT_SIZE : SIZES[shape as BoxKind];
      skeleton = {
        type: shape,
        id,
        x: 0,
        y: 0,
        width: size.w,
        height: size.h,
        strokeColor: "#1e1e1e",
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: 2,
        roughness: 1,
        roundness: shape === "rectangle" ? { type: ROUNDNESS.ADAPTIVE_RADIUS } : shape === "diamond" ? { type: ROUNDNESS.PROPORTIONAL_RADIUS } : null,
        ...(label ? { label: { text: label, fontSize: compact ? 16 : 20 } } : {}),
      };
    }
    const created = convertToExcalidrawElements([skeleton] as never, { regenerateIds: false });
    for (const el of created) {
      this.put(el.id === id ? ({ ...el, customData: { ...(el.customData ?? {}), handle } } as El) : el);
    }
    if (style) this.applyStyle(id, style);
    return id;
  }

  // ───────────────────────── geometry ─────────────────────────

  moveBy(id: string, dx: number, dy: number, carryChildren = true) {
    const el = this.get(id);
    if (!el || (!dx && !dy)) return;
    // Things drawn inside a box travel with it (computed before the box moves).
    const children = carryChildren ? this.childrenOf(id) : [];
    this.put(bump(el, { x: el.x + dx, y: el.y + dy }));
    for (const c of children) this.moveBy(c.id, dx, dy, false);
    const text = this.boundText(id);
    if (text) this.put(bump(text, { x: text.x + dx, y: text.y + dy }));
    this.reroute([id]);
  }

  moveTo(id: string, x: number, y: number) {
    const el = this.get(id);
    if (el) this.moveBy(id, x - el.x, y - el.y);
  }

  resize(id: string, factor: number) {
    const el = this.get(id);
    if (!el) return;
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const w = Math.max(20, Math.round(el.width * factor));
    const h = Math.max(20, Math.round(el.height * factor));
    const patch: Loose = { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
    if (el.type === "text") patch.fontSize = Math.max(8, Math.round(L(el).fontSize * factor));
    this.put(bump(el, patch));
    this.centerBoundText(id);
    this.reroute([id]);
  }

  private centerBoundText(id: string) {
    const el = this.get(id);
    const text = this.boundText(id);
    if (!el || !text) return;
    this.put(bump(text, { x: el.x + el.width / 2 - text.width / 2, y: el.y + el.height / 2 - text.height / 2 }));
  }

  // ───────────────────────── arrows ─────────────────────────

  /** The arrow from `a` to `b` (directed), or in either direction when `directed` is false. */
  arrowBetween(a: string, b: string, directed = true): El | undefined {
    return this.arrowsOf(a).find((ar) => {
      const s = L(ar).startBinding?.elementId;
      const e = L(ar).endBinding?.elementId;
      return (s === a && e === b) || (!directed && s === b && e === a);
    });
  }

  /** Arrows A→B and B→A are drawn side by side ("lanes") instead of on top of each other. */
  private laneOf(ar: El): number {
    return Number((ar.customData as { lane?: number } | undefined)?.lane ?? 0);
  }

  isConnected(a: string, b: string): boolean {
    return this.arrowsOf(a).some((ar) => {
      const s = L(ar).startBinding?.elementId;
      const e = L(ar).endBinding?.elementId;
      return (s === a && e === b) || (s === b && e === a);
    });
  }

  connect(a: string, b: string, label: string | undefined, style: StylePatch | undefined): string | null {
    const ea = this.get(a);
    const eb = this.get(b);
    if (!ea || !eb || a === b) return null;
    // A reverse arrow already exists: put both on parallel lanes so neither hides the other.
    const reverse = this.arrowBetween(b, a);
    const lane = reverse ? 1 : 0;
    if (reverse && this.laneOf(reverse) !== 1) {
      this.put(bump(reverse, { customData: { ...(reverse.customData ?? {}), lane: 1 } }));
      this.reroute([b]);
    }
    const [start, end] = endpoints(ea, eb, lane);
    const id = `vc-a-${rand().toString(36)}${Date.now().toString(36)}`;
    const skeleton: Loose = {
      type: "arrow",
      id,
      x: start[0],
      y: start[1],
      width: end[0] - start[0],
      height: end[1] - start[1],
      points: [
        [0, 0],
        [end[0] - start[0], end[1] - start[1]],
      ],
      strokeColor: "#1e1e1e",
      strokeWidth: 3, // a bit heavier than Excalidraw's default so arrows read clearly
      roughness: 1,
      endArrowhead: "arrow",
      ...(label ? { label: { text: label, fontSize: 18 } } : {}),
    };
    const created = convertToExcalidrawElements([skeleton] as never, { regenerateIds: false });
    for (const el of created) {
      if (el.id === id) {
        this.put({
          ...el,
          ...(lane ? { customData: { ...(el.customData ?? {}), lane } } : {}),
          startBinding: { elementId: a, focus: 0, gap: ARROW_GAP },
          endBinding: { elementId: b, focus: 0, gap: ARROW_GAP },
        } as El);
      } else {
        this.put(el);
      }
    }
    for (const shapeId of [a, b]) {
      const s = this.get(shapeId)!;
      const bound = [...(s.boundElements ?? [])];
      if (!bound.some((x) => x.id === id)) bound.push({ id, type: "arrow" });
      this.put(bump(s, { boundElements: bound }));
    }
    this.centerArrowLabel(id);
    if (style) this.applyStyle(id, style);
    return id;
  }

  /** Recomputes straight arrows attached to any of `ids`. */
  reroute(ids: string[]) {
    const done = new Set<string>();
    for (const id of ids) {
      for (const ar of this.arrowsOf(id)) {
        if (done.has(ar.id)) continue;
        done.add(ar.id);
        const pts = L(ar).points as [number, number][];
        const absStart: [number, number] = [ar.x + pts[0][0], ar.y + pts[0][1]];
        const absEnd: [number, number] = [ar.x + pts[pts.length - 1][0], ar.y + pts[pts.length - 1][1]];
        const sEl = L(ar).startBinding ? this.get(L(ar).startBinding.elementId) : undefined;
        const eEl = L(ar).endBinding ? this.get(L(ar).endBinding.elementId) : undefined;
        let start = absStart;
        let end = absEnd;
        const style = arrowStyleOf(ar);
        if (sEl && eEl) [start, end] = endpoints(sEl, eEl, this.laneOf(ar), style);
        else if (sEl) start = edgePoint(sEl, absEnd);
        else if (eEl) end = edgePoint(eEl, absStart);
        this.put(bump(ar, shapeArrow(start, end, style)));
        this.centerArrowLabel(ar.id);
      }
    }
  }

  /** Re-draws one arrow's path (after a style change) without moving its ends. */
  routeArrow(arrowId: string) {
    const ar = this.get(arrowId);
    if (!ar) return;
    const pts = L(ar).points as [number, number][];
    const start: [number, number] = [ar.x + pts[0][0], ar.y + pts[0][1]];
    const end: [number, number] = [ar.x + pts[pts.length - 1][0], ar.y + pts[pts.length - 1][1]];
    const sEl = L(ar).startBinding ? this.get(L(ar).startBinding.elementId) : undefined;
    const eEl = L(ar).endBinding ? this.get(L(ar).endBinding.elementId) : undefined;
    const style = arrowStyleOf(ar);
    const [s, e] = sEl && eEl ? endpoints(sEl, eEl, this.laneOf(ar), style) : [start, end];
    this.put(bump(ar, shapeArrow(s, e, style)));
    this.centerArrowLabel(arrowId);
  }

  private centerArrowLabel(arrowId: string) {
    const ar = this.get(arrowId);
    const text = this.boundText(arrowId);
    if (!ar || !text) return;
    const pts = L(ar).points as [number, number][];
    const mid =
      pts.length === 2
        ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2]
        : pts.length % 2 === 1
          ? pts[(pts.length - 1) / 2]
          : [(pts[pts.length / 2 - 1][0] + pts[pts.length / 2][0]) / 2, (pts[pts.length / 2 - 1][1] + pts[pts.length / 2][1]) / 2];
    this.put(bump(text, { x: ar.x + mid[0] - text.width / 2, y: ar.y + mid[1] - text.height / 2 }));
  }

  // ───────────────────────── text ─────────────────────────

  relabel(id: string, text: string, font: TextOpts = {}) {
    const el = this.get(id);
    if (!el) return;
    if (el.type === "frame") {
      this.put(bump(el, { name: text }));
      return;
    }
    if (el.type === "text") {
      const opts = {
        fontSize: font.fontSize ?? L(el).fontSize,
        fontFamily: font.fontFamily ?? L(el).fontFamily,
        textAlign: font.textAlign ?? L(el).textAlign,
      };
      const [tmp] = convertToExcalidrawElements([{ type: "text", x: el.x, y: el.y, text, ...opts }] as never);
      this.put(bump(el, { ...opts, text: L(tmp).text, originalText: L(tmp).originalText ?? text, width: tmp.width, height: tmp.height }));
      return;
    }
    const isArrow = el.type === "arrow" || el.type === "line";
    const current = this.boundText(id);
    const labelOpts: Loose = {
      text,
      fontSize: font.fontSize ?? (current ? L(current).fontSize : isArrow ? 18 : 20),
      ...(font.fontFamily ?? (current && L(current).fontFamily) ? { fontFamily: font.fontFamily ?? L(current!).fontFamily } : {}),
      ...(font.textAlign ?? (current && L(current).textAlign) ? { textAlign: font.textAlign ?? L(current!).textAlign } : {}),
      ...(font.verticalAlign ?? (current && L(current).verticalAlign) ? { verticalAlign: font.verticalAlign ?? L(current!).verticalAlign } : {}),
    };
    const skeleton: Loose = isArrow
      ? { type: "arrow", x: el.x, y: el.y, width: el.width, height: el.height, points: L(el).points, label: labelOpts }
      : { type: el.type, x: el.x, y: el.y, width: el.width, height: el.height, label: labelOpts };
    const tmp = convertToExcalidrawElements([skeleton] as never);
    const tmpContainer = tmp[0];
    const tmpText = tmp.find((t) => t.type === "text");
    if (!tmpText) return;
    const existing = this.boundText(id);
    const textEl = {
      ...tmpText,
      id: existing?.id ?? tmpText.id,
      containerId: id,
      strokeColor: existing?.strokeColor ?? tmpText.strokeColor,
      version: (existing?.version ?? 0) + 1,
      versionNonce: rand(),
    } as El;
    this.put(textEl);
    if (!existing) {
      const bound = [...(el.boundElements ?? []), { id: textEl.id, type: "text" as const }];
      this.put(bump(el, { boundElements: bound }));
    }
    if (!isArrow && tmpContainer.height > el.height) {
      this.put(bump(this.get(id)!, { height: tmpContainer.height, y: el.y - (tmpContainer.height - el.height) / 2 }));
    }
    if (isArrow) this.centerArrowLabel(id);
    else if (L(textEl).verticalAlign === "top") this.labelToTop(id);
    else this.centerBoundText(id);
  }

  /** Current label text of an element (its bound text, its own text, or a frame's name). */
  labelOf(id: string): string {
    const el = this.get(id);
    if (!el) return "";
    if (el.type === "frame") return String(L(el).name ?? "");
    const t = el.type === "text" ? el : this.boundText(id);
    return t ? String(L(t).originalText ?? L(t).text ?? "") : "";
  }

  // ───────────────────────── properties panel parity ─────────────────────────

  /** Applies any Excalidraw property: colours, fill, stroke, sloppiness, edges, opacity, fonts, size, position, angle, arrowheads, arrow type, link. */
  setProps(id: string, p: PropPatch) {
    const el = this.get(id);
    if (!el) return;
    const isLinear = el.type === "arrow" || el.type === "line";
    const isText = el.type === "text";
    const patch: Loose = {};
    if (p.strokeColor) patch.strokeColor = resolveColor(p.strokeColor, "stroke");
    if (p.backgroundColor !== undefined && !isText) {
      patch.backgroundColor = resolveColor(p.backgroundColor, "fill");
      if (patch.backgroundColor !== "transparent" && !p.fillStyle && !L(el).fillStyle) patch.fillStyle = "solid";
    }
    if (p.fillStyle && !isText) patch.fillStyle = p.fillStyle;
    if (p.strokeWidth !== undefined && p.strokeWidth > 0) patch.strokeWidth = p.strokeWidth;
    if (p.strokeStyle) patch.strokeStyle = p.strokeStyle;
    if (p.roughness !== undefined) patch.roughness = p.roughness;
    if (p.opacity !== undefined) patch.opacity = Math.max(0, Math.min(100, Math.round(p.opacity)));
    if (p.angle !== undefined) patch.angle = (((p.angle % 360) + 360) % 360) * (Math.PI / 180);
    if (p.link !== undefined) patch.link = p.link || null;
    if (p.edges && !isText) {
      if (isLinear) patch.roundness = p.edges === "round" ? { type: ROUNDNESS.PROPORTIONAL_RADIUS } : null;
      else patch.roundness = p.edges === "round" ? { type: el.type === "rectangle" ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS } : null;
    }
    if (isLinear && p.startArrowhead) patch.startArrowhead = p.startArrowhead === "none" ? null : p.startArrowhead;
    if (isLinear && p.endArrowhead) patch.endArrowhead = p.endArrowhead === "none" ? null : p.endArrowhead;
    if (Object.keys(patch).length) this.put(bump(el, patch));

    // Text: font family/size/alignment/colour on the element's text
    if (p.fontSize || p.fontFamily || p.textAlign || p.verticalAlign) {
      this.relabel(id, this.labelOf(id) || (isText ? " " : ""), {
        fontSize: p.fontSize,
        fontFamily: p.fontFamily ? FONTS[p.fontFamily] : undefined,
        textAlign: p.textAlign,
        verticalAlign: p.verticalAlign,
      });
    }
    if (p.textColor) {
      const t = isText ? this.get(id) : this.boundText(id);
      if (t) this.put(bump(t, { strokeColor: resolveColor(p.textColor, "stroke") }));
    }

    // Exact size (top-left stays put) and position
    if ((p.width || p.height) && !isLinear) {
      const cur = this.get(id)!;
      if (isText && cur.width > 0 && p.width && !p.fontSize) {
        // Text has no box to stretch: scale the font instead
        this.resize(id, p.width / cur.width);
      } else if (!isText) {
        this.put(bump(cur, { width: Math.max(1, p.width ?? cur.width), height: Math.max(1, p.height ?? cur.height) }));
        const t = this.boundText(id);
        if (t && L(t).verticalAlign === "top") this.labelToTop(id);
        else this.centerBoundText(id);
        this.reroute([id]);
      }
    }
    if (p.x !== undefined || p.y !== undefined) {
      const cur = this.get(id)!;
      this.moveTo(id, p.x ?? cur.x, p.y ?? cur.y);
    }
    if (isLinear && p.arrowType) {
      const cur = this.get(id)!;
      this.put(bump(cur, { customData: { ...(cur.customData ?? {}), arrowStyle: p.arrowType } }));
      this.routeArrow(id);
    }
  }

  /** Turns a box into an ellipse/diamond (or back), keeping its label and arrows. */
  changeType(id: string, shape: BoxKind) {
    const el = this.get(id);
    if (!el || el.type === shape || !["rectangle", "ellipse", "diamond"].includes(el.type)) return false;
    const roundness = shape === "rectangle" ? { type: ROUNDNESS.ADAPTIVE_RADIUS } : shape === "diamond" ? { type: ROUNDNESS.PROPORTIONAL_RADIUS } : null;
    this.put(bump(el, { type: shape, roundness }));
    const t = this.boundText(id);
    if (t && L(t).verticalAlign === "top") this.labelToTop(id);
    else this.centerBoundText(id);
    this.reroute([id]);
    return true;
  }

  /** Everything that belongs to a shape: itself, its label, and what sits inside it. */
  private withContents(ids: string[]): string[] {
    const out = new Set<string>();
    for (const id of ids) {
      out.add(id);
      const t = this.boundText(id);
      if (t) out.add(t.id);
      for (const c of this.childrenOf(id)) {
        out.add(c.id);
        const ct = this.boundText(c.id);
        if (ct) out.add(ct.id);
      }
    }
    return [...out];
  }

  /** Copies shapes (with labels and contents), offset by (dx, dy). Returns the new top-level ids. */
  duplicate(ids: string[], dx: number, dy: number): string[] {
    const all = this.withContents(ids);
    const idMap = new Map<string, string>();
    for (const id of all) idMap.set(id, `vc-${rand().toString(36)}${Date.now().toString(36)}`);
    const groupMap = new Map<string, string>();
    const newGroup = (g: string) => {
      if (!groupMap.has(g)) groupMap.set(g, `g-${rand().toString(36)}`);
      return groupMap.get(g)!;
    };
    for (const id of all) {
      const el = this.get(id)!;
      const nid = idMap.get(id)!;
      const copy: Loose = {
        ...el,
        id: nid,
        x: el.x + dx,
        y: el.y + dy,
        seed: rand(),
        version: 1,
        versionNonce: rand(),
        updated: Date.now(),
        groupIds: (el.groupIds ?? []).map(newGroup),
        boundElements: (el.boundElements ?? []).filter((b) => idMap.has(b.id)).map((b) => ({ ...b, id: idMap.get(b.id)! })),
      };
      delete copy.index; // Excalidraw assigns a fresh z-index
      if (L(el).containerId) copy.containerId = idMap.get(L(el).containerId) ?? null;
      if (isNameable(el)) {
        const handle = this.handles.assign(nid);
        copy.customData = { ...(el.customData ?? {}), handle };
      }
      this.put(copy as El);
    }
    return ids.map((id) => idMap.get(id)!).filter(Boolean);
  }

  /** Groups shapes together with their labels and contents (Excalidraw groups: they move and select together). */
  group(ids: string[]) {
    const gid = `g-${rand().toString(36)}${Date.now().toString(36)}`;
    for (const id of this.withContents(ids)) {
      const el = this.get(id)!;
      this.put(bump(el, { groupIds: [...(el.groupIds ?? []), gid] }));
    }
  }

  /** Removes the outermost group the shapes are in. */
  ungroup(ids: string[]): boolean {
    let changed = false;
    const targets = ids.map((id) => this.get(id)).filter((e): e is El => !!e);
    const outer = new Set(targets.map((e) => (e.groupIds ?? [])[e.groupIds.length - 1]).filter(Boolean));
    if (!outer.size) return false;
    for (const el of this.live()) {
      const gs = el.groupIds ?? [];
      if (gs.length && outer.has(gs[gs.length - 1])) {
        this.put(bump(el, { groupIds: gs.slice(0, -1) }));
        changed = true;
      }
    }
    return changed;
  }

  setLocked(ids: string[], locked: boolean) {
    for (const id of this.withContents(ids)) this.put(bump(this.get(id)!, { locked }));
  }

  /** Layers: bring to front / send to back / one step forward / backward. */
  reorder(ids: string[], to: "front" | "back" | "forward" | "backward") {
    const moving = new Set(this.withContents(ids));
    const block = this.order.filter((id) => moving.has(id));
    const rest = this.order.filter((id) => !moving.has(id));
    if (!block.length) return;
    let at: number;
    if (to === "front") at = rest.length;
    else if (to === "back") at = 0;
    else {
      const first = this.order.indexOf(block[0]);
      const before = this.order.slice(0, first).filter((id) => !moving.has(id)).length;
      at = Math.max(0, Math.min(rest.length, before + (to === "forward" ? 1 : -1)));
    }
    this.order = [...rest.slice(0, at), ...block, ...rest.slice(at)];
    for (const id of block) this.put(bump(this.get(id)!, {}));
  }

  /** A free-standing arrow or line from `start` to `end` (optionally starting at a shape). */
  freeLinear(type: "arrow" | "line", start: [number, number], end: [number, number], label?: string, startAt?: string): string {
    const id = `vc-a-${rand().toString(36)}${Date.now().toString(36)}`;
    const created = convertToExcalidrawElements(
      [
        {
          type,
          id,
          x: start[0],
          y: start[1],
          width: end[0] - start[0],
          height: end[1] - start[1],
          points: [
            [0, 0],
            [end[0] - start[0], end[1] - start[1]],
          ],
          strokeColor: "#1e1e1e",
          strokeWidth: type === "arrow" ? 3 : 2,
          roughness: 1,
          ...(type === "arrow" ? { endArrowhead: "arrow" } : {}),
          ...(label && type === "arrow" ? { label: { text: label, fontSize: 18 } } : {}),
        },
      ] as never,
      { regenerateIds: false },
    );
    for (const el of created) {
      this.put(el.id === id && startAt ? ({ ...el, startBinding: { elementId: startAt, focus: 0, gap: ARROW_GAP } } as El) : el);
    }
    if (startAt) {
      const s = this.get(startAt)!;
      this.put(bump(s, { boundElements: [...(s.boundElements ?? []), { id, type: "arrow" }] }));
    }
    this.centerArrowLabel(id);
    return id;
  }

  /** Creates a frame around the given shapes (or an empty one). Returns its id. */
  frameAround(ids: string[], name: string | undefined, at: { x: number; y: number }): string {
    const id = `vc-f-${rand().toString(36)}${Date.now().toString(36)}`;
    const kids = this.withContents(ids);
    const els = kids.map((k) => this.get(k)!).filter(Boolean);
    const pad = 40;
    const box = els.length
      ? {
          x: Math.min(...els.map((e) => e.x)) - pad,
          y: Math.min(...els.map((e) => e.y)) - pad,
          w: Math.max(...els.map((e) => e.x + e.width)) - Math.min(...els.map((e) => e.x)) + pad * 2,
          h: Math.max(...els.map((e) => e.y + e.height)) - Math.min(...els.map((e) => e.y)) + pad * 2,
        }
      : { x: at.x - SIZES.frame.w / 2, y: at.y - SIZES.frame.h / 2, w: SIZES.frame.w, h: SIZES.frame.h };
    const [frame] = convertToExcalidrawElements(
      [{ type: "frame", id, x: box.x, y: box.y, width: box.w, height: box.h, name: name || null, children: [] }] as never,
      { regenerateIds: false },
    );
    const handle = this.handles.assign(id);
    this.put({ ...frame, customData: { ...(frame.customData ?? {}), handle } } as El);
    for (const e of els) this.put(bump(e, { frameId: id }));
    return id;
  }

  // ───────────────────────── style ─────────────────────────

  applyStyle(id: string, style: StylePatch) {
    const el = this.get(id);
    if (!el) return;
    const patch: Loose = {};
    const isLinear = el.type === "arrow" || el.type === "line";
    const isText = el.type === "text";
    if (style.color) {
      const { fill, stroke } = PALETTE[style.color.name];
      const target = style.color.target;
      if (target === "text") {
        const t = isText ? el : this.boundText(id);
        if (t) this.put(bump(this.get(t.id)!, { strokeColor: stroke }));
      } else if (target === "stroke" || isLinear || isText) {
        patch.strokeColor = stroke;
      } else {
        patch.backgroundColor = fill;
        if (L(el).fillStyle !== "hachure" && L(el).fillStyle !== "cross-hatch") patch.fillStyle = "solid";
        if (style.color.name === "black") {
          const t = this.boundText(id);
          if (t) this.put(bump(t, { strokeColor: "#ffffff" }));
        }
      }
    }
    if (style.noFill) patch.backgroundColor = "transparent";
    if (style.strokeStyle) patch.strokeStyle = style.strokeStyle;
    if (style.strokeWidth) patch.strokeWidth = STROKE_WIDTH[style.strokeWidth];
    if (style.fillStyle && !isLinear && !isText) patch.fillStyle = style.fillStyle;
    if (Object.keys(patch).length) this.put(bump(this.get(id)!, patch));
  }

  // ───────────────────────── delete ─────────────────────────

  /**
   * Deletes elements and their labels, like Excalidraw: arrows attached to a
   * deleted shape stay on the canvas, unbound from it. Deleting an arrow
   * itself (or "everything") removes it.
   */
  remove(ids: string[]) {
    const kill = new Set<string>(ids);
    for (const id of ids) {
      for (const ar of this.arrowsOf(id)) {
        if (kill.has(ar.id)) continue;
        const patch: Loose = {};
        if (L(ar).startBinding?.elementId === id) patch.startBinding = null;
        if (L(ar).endBinding?.elementId === id) patch.endBinding = null;
        if (Object.keys(patch).length) this.put(bump(ar, patch));
      }
    }
    for (const id of [...kill]) {
      const t = this.boundText(id);
      if (t) kill.add(t.id);
    }
    for (const id of kill) {
      const el = this.get(id);
      if (el && !el.isDeleted) this.put(bump(el, { isDeleted: true }));
    }
    // Drop dangling references from survivors
    for (const el of this.live()) {
      const bound = el.boundElements ?? [];
      if (bound.some((b) => kill.has(b.id))) this.put(bump(el, { boundElements: bound.filter((b) => !kill.has(b.id)) }));
    }
  }
}

export function kindOf(el: El): TargetKind | "other" {
  switch (el.type) {
    case "rectangle":
    case "ellipse":
    case "diamond":
    case "text":
      return el.type;
    case "arrow":
    case "line":
      return "arrow";
    case "frame":
      return "frame";
    default:
      return "other";
  }
}

// ───────────────────────── geometry helpers ─────────────────────────

const center = (el: El): [number, number] => [el.x + el.width / 2, el.y + el.height / 2];

/** Point on the element's outline in the direction of `toward`, pushed out by the arrow gap. */
function edgePoint(el: El, toward: [number, number]): [number, number] {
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

const LANE_OFFSET = 26; // wide enough that two-way arrows' labels don't collide

const arrowStyleOf = (ar: El): ArrowStyle => ((ar.customData as { arrowStyle?: ArrowStyle } | undefined)?.arrowStyle ?? "straight");

/** Points, size and roundness for an arrow from `start` to `end` in the given style. */
function shapeArrow(start: [number, number], end: [number, number], style: ArrowStyle): Loose {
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
    roundness = { type: ROUNDNESS.PROPORTIONAL_RADIUS };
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
function endpoints(a: El, b: El, lane = 0, style: ArrowStyle = "straight"): [[number, number], [number, number]] {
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
  const nx = (-dy / len) * LANE_OFFSET * lane;
  const ny = (dx / len) * LANE_OFFSET * lane;
  return [
    [s[0] + nx, s[1] + ny],
    [e[0] + nx, e[1] + ny],
  ];
}
