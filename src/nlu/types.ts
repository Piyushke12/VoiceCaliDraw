/** Everything Excalidraw can draw from a command (images/freehand need a mouse or file). */
export type ShapeKind = "rectangle" | "ellipse" | "diamond" | "text" | "arrow" | "line" | "frame";
export type BoxKind = "rectangle" | "ellipse" | "diamond";
export type TargetKind = "rectangle" | "ellipse" | "diamond" | "text" | "arrow" | "frame";

export type ColorName =
  | "red"
  | "pink"
  | "purple"
  | "blue"
  | "teal"
  | "green"
  | "yellow"
  | "orange"
  | "gray"
  | "black"
  | "white";

export type Direction = "left" | "right" | "above" | "below";

/** A spoken reference to one or more elements on the canvas. */
export type Ref =
  | { kind: "handle"; n: number }
  | { kind: "pronoun"; plural: boolean }
  | {
      kind: "desc";
      shape?: TargetKind;
      color?: ColorName;
      label?: string;
      ordinal?: "first" | "last";
    }
  | { kind: "all"; shape?: TargetKind }
  | { kind: "selection" }
  | { kind: "list"; items: Ref[]; raw?: string }
  /** The arrow (or line) connecting two elements, in either direction. */
  | { kind: "between"; from: Ref; to: Ref };

export interface Placement {
  /** "inside" stacks the element(s) within `of`, growing it to fit. */
  dir: Direction | "inside";
  of?: Ref;
}

export interface StylePatch {
  color?: { name: ColorName; target: "fill" | "stroke" | "text" | "auto" };
  noFill?: boolean;
  strokeStyle?: "solid" | "dashed" | "dotted";
  strokeWidth?: "thin" | "regular" | "thick";
  fillStyle?: "solid" | "hachure" | "cross-hatch";
}

export type Arrowhead =
  | "arrow"
  | "bar"
  | "dot"
  | "circle"
  | "circle_outline"
  | "triangle"
  | "triangle_outline"
  | "diamond"
  | "diamond_outline"
  | "crowfoot_one"
  | "crowfoot_many"
  | "crowfoot_one_or_many";

/**
 * Any property from Excalidraw's properties panel (plus exact geometry).
 * Colours are CSS colours ("#1971c2", "transparent") or palette names ("red").
 */
export interface PropPatch {
  strokeColor?: string;
  backgroundColor?: string;
  textColor?: string;
  fillStyle?: "hachure" | "cross-hatch" | "solid" | "zigzag";
  strokeWidth?: number;
  strokeStyle?: "solid" | "dashed" | "dotted";
  roughness?: 0 | 1 | 2;
  opacity?: number;
  edges?: "sharp" | "round";
  fontSize?: number;
  fontFamily?: "hand" | "normal" | "code";
  textAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle" | "bottom";
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  /** Degrees, clockwise. */
  angle?: number;
  startArrowhead?: Arrowhead | "none";
  endArrowhead?: Arrowhead | "none";
  arrowType?: "straight" | "curved" | "elbow";
  link?: string | null;
}

export type AlignEdge = "left" | "center" | "right" | "top" | "middle" | "bottom";

export type Command =
  | {
      type: "create";
      shape: ShapeKind;
      count: number;
      labels: string[];
      style?: StylePatch;
      placement?: Placement;
      layout: "row" | "column";
      /** The label was guessed from leftover words rather than "called …" (less reliable). */
      implicitLabel?: boolean;
    }
  | { type: "connect"; chain: Ref[]; label?: string; style?: StylePatch; bothWays?: boolean }
  | { type: "move"; target: Ref; placement: Placement }
  | { type: "nudge"; target: Ref; dir: Direction; amount: number }
  | { type: "delete"; target: Ref }
  | { type: "style"; target: Ref; style: StylePatch; props?: PropPatch }
  | { type: "changeType"; target: Ref; shape: BoxKind }
  | { type: "duplicate"; target: Ref; count: number }
  | { type: "group"; target: Ref }
  | { type: "ungroup"; target: Ref }
  | { type: "lock"; target: Ref; locked: boolean }
  | { type: "layer"; target: Ref; to: "front" | "back" | "forward" | "backward" }
  | { type: "align"; target: Ref; edge: AlignEdge }
  | { type: "distribute"; target: Ref; axis: "horizontal" | "vertical" }
  | { type: "flip"; target: Ref; axis: "horizontal" | "vertical" }
  | { type: "frame"; target?: Ref; name?: string }
  | { type: "canvas"; background?: string; grid?: boolean; theme?: "light" | "dark" }
  | { type: "relabel"; target: Ref; text: string; find?: string }
  | { type: "resize"; target: Ref; factor: number }
  | { type: "select"; target: Ref }
  | { type: "deselect" }
  | { type: "undo"; times: number }
  | { type: "redo"; times: number }
  | { type: "arrange"; target: Ref; layout: "row" | "column" }
  | { type: "tidy" }
  /** Remove arrows that have a loose end (not attached to a shape at one or both ends). */
  | { type: "strays" }
  /**
   * Put a new box into an existing flow: "add a cache between the backend and the worker" (rewires A -> X -> B and drops the
   * direct arrow), "put a rate limiter before the worker" (every arrow into it now goes through X), "… after the queue".
   */
  | { type: "splice"; label: string; mode: "between"; a: Ref; b: Ref }
  | { type: "splice"; label: string; mode: "before" | "after"; of: Ref }
  | { type: "zoomToFit" }
  | { type: "clear" }
  | { type: "help" };

export type ParseResult =
  /** `confident: false` = the rules guessed; prefer the language model when available. */
  | { ok: true; commands: Command[]; confident: boolean }
  | { ok: false; reason: string };
