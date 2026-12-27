export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

// Contract between the browser and the /api/intent server endpoint.
// The LLM writes the DSL (src/dsl/dsl.ts); the server compiles it to `LlmCommand[]`, and the browser validates
// and converts those into the same `Command` objects the rule parser produces.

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
  | "strays"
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
  /** relabel: replace just this part of the existing label with `text` (otherwise the whole label is replaced). */
  find?: string;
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
  /** The last few turns: what the speaker said, and what the assistant answered (its DSL and say lines). */
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  /** "meeting": the speakers are talking to each other, not to the assistant (see MEETING_RULES). Default "assistant". */
  mode?: "assistant" | "meeting";
}

export type IntentResponse =
  | { ok: true; commands: LlmCommand[]; /** The model's answer in the DSL (for the history view). */ dsl?: string; model: string; ms: number }
  | { ok: false; error: string; code: "not_configured" | "bad_request" | "upstream" | "timeout" };
