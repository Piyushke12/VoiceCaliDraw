// Contract between the browser and the /api/intent server endpoint.
// The LLM returns `LlmCommand[]`; the browser validates and converts them into
// the same `Command` objects the rule parser produces.

export const COLORS = ["red", "pink", "purple", "blue", "teal", "green", "yellow", "orange", "gray", "black", "white"] as const;

export type LlmAction =
  | "create"
  | "connect"
  | "move"
  | "nudge"
  | "delete"
  | "style"
  | "relabel"
  | "resize"
  | "select"
  | "deselect"
  | "undo"
  | "redo"
  | "arrange"
  | "tidy"
  | "change_type"
  | "duplicate"
  | "group"
  | "ungroup"
  | "lock"
  | "unlock"
  | "bring_to_front"
  | "send_to_back"
  | "bring_forward"
  | "send_backward"
  | "align"
  | "distribute"
  | "flip"
  | "frame"
  | "canvas"
  | "zoom_to_fit"
  | "clear"
  | "help";

export interface LlmCommand {
  action: LlmAction;
  shape?: "rectangle" | "ellipse" | "diamond" | "text" | "arrow" | "line" | "frame";
  labels?: string[];
  count?: number;
  targets?: string[];
  from?: string[];
  to?: string[];
  position?: "left" | "right" | "above" | "below" | "inside";
  relative_to?: string;
  layout?: "row" | "column";
  color?: (typeof COLORS)[number];
  color_part?: "fill" | "stroke" | "text" | "auto";
  stroke_style?: "solid" | "dashed" | "dotted";
  stroke_width?: "thin" | "regular" | "thick" | "extra_thick";
  no_fill?: boolean;
  text?: string;
  factor?: number;
  amount?: number;
  times?: number;
  arrow_label?: string;
  both_ways?: boolean;
  // Full Excalidraw property set (style / create)
  stroke_color?: string;
  background_color?: string;
  text_color?: string;
  fill_style?: "hachure" | "cross-hatch" | "solid" | "zigzag";
  sloppiness?: "architect" | "artist" | "cartoonist";
  opacity?: number;
  edges?: "sharp" | "round";
  font_size?: number;
  font_family?: "hand" | "normal" | "code";
  text_align?: "left" | "center" | "right";
  vertical_align?: "top" | "middle" | "bottom";
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  angle?: number;
  start_arrowhead?: string;
  end_arrowhead?: string;
  arrow_type?: "straight" | "curved" | "elbow";
  link?: string;
  align?: "left" | "center" | "right" | "top" | "middle" | "bottom";
  axis?: "horizontal" | "vertical";
  name?: string;
  grid?: boolean;
  theme?: "light" | "dark";
}

export interface IntentRequest {
  text: string;
  /** One line per element, e.g. `#2 rectangle "Login" fill=blue [selected]`. */
  canvas: string[];
}

export type IntentResponse =
  | { ok: true; commands: LlmCommand[]; model: string; ms: number }
  | { ok: false; error: string; code: "not_configured" | "bad_request" | "upstream" | "timeout" };

const ARROWHEADS = [
  "none", "arrow", "bar", "dot", "circle", "circle_outline", "triangle", "triangle_outline",
  "diamond", "diamond_outline", "crowfoot_one", "crowfoot_many", "crowfoot_one_or_many",
];
const ref = { type: "string" };
const refs = { type: "array", items: ref };

/** JSON Schema the model's output must follow (sent as responseJsonSchema). */
export const INTENT_JSON_SCHEMA = {
  type: "object",
  properties: {
    commands: {
      type: "array",
      items: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "create", "connect", "move", "nudge", "delete", "style", "relabel", "resize", "select", "deselect", "undo", "redo",
              "arrange", "tidy", "change_type", "duplicate", "group", "ungroup", "lock", "unlock",
              "bring_to_front", "send_to_back", "bring_forward", "send_backward", "align", "distribute", "flip", "frame", "canvas",
              "zoom_to_fit", "clear", "help",
            ],
          },
          shape: { type: "string", enum: ["rectangle", "ellipse", "diamond", "text", "arrow", "line", "frame"] },
          labels: { type: "array", items: { type: "string" } },
          count: { type: "integer" },
          targets: refs,
          from: refs,
          to: refs,
          position: { type: "string", enum: ["left", "right", "above", "below", "inside"] },
          relative_to: ref,
          layout: { type: "string", enum: ["row", "column"] },
          color: { type: "string", enum: [...COLORS] },
          color_part: { type: "string", enum: ["fill", "stroke", "text", "auto"] },
          stroke_style: { type: "string", enum: ["solid", "dashed", "dotted"] },
          stroke_width: { type: "string", enum: ["thin", "regular", "thick", "extra_thick"] },
          no_fill: { type: "boolean" },
          text: { type: "string" },
          factor: { type: "number" },
          amount: { type: "number" },
          times: { type: "integer" },
          arrow_label: { type: "string" },
          both_ways: { type: "boolean" },
          stroke_color: { type: "string" },
          background_color: { type: "string" },
          text_color: { type: "string" },
          fill_style: { type: "string", enum: ["hachure", "cross-hatch", "solid", "zigzag"] },
          sloppiness: { type: "string", enum: ["architect", "artist", "cartoonist"] },
          opacity: { type: "number" },
          edges: { type: "string", enum: ["sharp", "round"] },
          font_size: { type: "number" },
          font_family: { type: "string", enum: ["hand", "normal", "code"] },
          text_align: { type: "string", enum: ["left", "center", "right"] },
          vertical_align: { type: "string", enum: ["top", "middle", "bottom"] },
          width: { type: "number" },
          height: { type: "number" },
          x: { type: "number" },
          y: { type: "number" },
          angle: { type: "number" },
          start_arrowhead: { type: "string", enum: ARROWHEADS },
          end_arrowhead: { type: "string", enum: ARROWHEADS },
          arrow_type: { type: "string", enum: ["straight", "curved", "elbow"] },
          link: { type: "string" },
          align: { type: "string", enum: ["left", "center", "right", "top", "middle", "bottom"] },
          axis: { type: "string", enum: ["horizontal", "vertical"] },
          name: { type: "string" },
          grid: { type: "boolean" },
          theme: { type: "string", enum: ["light", "dark"] },
        },
        required: ["action"],
      },
    },
  },
  required: ["commands"],
} as const;
