// A small line-based language for canvas edits: what the language model writes instead of JSON.
//
//   + Server, DB                         create two boxes
//   + ellipse "Cache" in=#7              create inside #7
//   Client, Gateway -> Server label=CEK  arrows, labelled
//   A <-> B                              both directions
//   set #3 fill=blue line=dashed         style
//   = #4~>#1 text="CEK"                  relabel the arrow #4 → #1
//   = #4~>#1 find="old" text="new"       change just that part of the label
//   mv #5 right=#2                       move
//   - #9                                 delete
//
// One statement per line; `//` starts a comment. Names are written bare ("Server") or quoted
// ("Prisma ORM"); the model always quotes. The compiler produces `LlmCommand`s, which the app
// already turns into executable commands, so everything after this stays unchanged.
//
// Why not JSON: ~5x fewer tokens (faster), each line is complete on its own (streams per line),
// and a tiny grammar is something a small local model can be forced to follow.
import { COLORS, type LlmCommand } from "../llm/types";

export interface DslError {
  line: number;
  text: string;
  message: string;
}
export interface DslResult {
  commands: LlmCommand[];
  errors: DslError[];
}

// ───────────────────────────── vocabulary ─────────────────────────────

const SHAPES = ["rectangle", "ellipse", "diamond", "text", "arrow", "line", "frame"] as const;
const SHAPE_ALIAS: Record<string, string> = { rect: "rectangle", box: "rectangle", circle: "ellipse", oval: "ellipse", decision: "diamond", note: "text" };
const DIRS = ["left", "right", "above", "below"] as const;
const ARROWHEADS = [
  "none", "arrow", "bar", "dot", "circle", "circle_outline", "triangle", "triangle_outline",
  "diamond", "diamond_outline", "crowfoot_one", "crowfoot_many", "crowfoot_one_or_many",
] as const;

type Kind = "str" | "num" | "int" | "bool" | readonly string[];
/** DSL key → LlmCommand field and value type. */
const KEYS: Record<string, { field: string; kind: Kind }> = {
  color: { field: "color", kind: COLORS },
  part: { field: "color_part", kind: ["fill", "stroke", "text", "auto"] },
  fill: { field: "background_color", kind: "str" },
  stroke: { field: "stroke_color", kind: "str" },
  textcolor: { field: "text_color", kind: "str" },
  fillstyle: { field: "fill_style", kind: ["hachure", "cross-hatch", "solid", "zigzag"] },
  line: { field: "stroke_style", kind: ["solid", "dashed", "dotted"] },
  weight: { field: "stroke_width", kind: ["thin", "regular", "thick", "extra_thick"] },
  rough: { field: "sloppiness", kind: ["architect", "artist", "cartoonist"] },
  opacity: { field: "opacity", kind: "num" },
  edges: { field: "edges", kind: ["sharp", "round"] },
  size: { field: "font_size", kind: "num" },
  font: { field: "font_family", kind: ["hand", "normal", "code"] },
  talign: { field: "text_align", kind: ["left", "center", "right"] },
  valign: { field: "vertical_align", kind: ["top", "middle", "bottom"] },
  w: { field: "width", kind: "num" },
  h: { field: "height", kind: "num" },
  x: { field: "x", kind: "num" },
  y: { field: "y", kind: "num" },
  angle: { field: "angle", kind: "num" },
  start: { field: "start_arrowhead", kind: ARROWHEADS },
  end: { field: "end_arrowhead", kind: ARROWHEADS },
  arrowtype: { field: "arrow_type", kind: ["straight", "curved", "elbow"] },
  link: { field: "link", kind: "str" },
  nofill: { field: "no_fill", kind: "bool" },
  // other fields
  label: { field: "arrow_label", kind: "str" },
  text: { field: "text", kind: "str" },
  find: { field: "find", kind: "str" },
  count: { field: "count", kind: "int" },
  layout: { field: "layout", kind: ["row", "column"] },
  dir: { field: "position", kind: DIRS },
  amount: { field: "amount", kind: "num" },
  factor: { field: "factor", kind: "num" },
  times: { field: "times", kind: "int" },
  axis: { field: "axis", kind: ["horizontal", "vertical"] },
  name: { field: "name", kind: "str" },
  bg: { field: "background_color", kind: "str" },
  grid: { field: "grid", kind: "bool" },
  theme: { field: "theme", kind: ["light", "dark"] },
};
/** Placement keys: `in=#7`, `right=#3` … → position + relative_to. */
const PLACEMENT: Record<string, string> = { in: "inside", left: "left", right: "right", above: "above", below: "below" };

/** Statement heads (besides + - =) and the action each one means. */
const HEADS: Record<string, string> = {
  mv: "move", nudge: "nudge", set: "style", scale: "resize", select: "select", deselect: "deselect", undo: "undo", redo: "redo",
  arrange: "arrange", tidy: "tidy", strays: "strays", shape: "change_type", dup: "duplicate", group: "group", ungroup: "ungroup", lock: "lock",
  unlock: "unlock", front: "bring_to_front", back: "send_to_back", forward: "bring_forward", backward: "send_backward",
  align: "align", distribute: "distribute", flip: "flip", frame: "frame", canvas: "canvas", zoomfit: "zoom_to_fit", clear: "clear", help: "help",
};
const HEAD_OF = Object.fromEntries(Object.entries(HEADS).map(([h, a]) => [a, h]));
const NO_TARGETS = new Set(["tidy", "strays", "deselect", "undo", "redo", "zoom_to_fit", "clear", "help", "canvas"]);

// ───────────────────────────── tokenizer ─────────────────────────────

type Tok =
  | { t: "str"; v: string }
  | { t: "ref"; v: string }
  | { t: "word"; v: string }
  | { t: "kv"; k: string; v: string }
  | { t: "comma" }
  | { t: "arrow" }
  | { t: "both" }
  | { t: "sym"; v: string };

class DslSyntaxError extends Error {}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  const isSpace = (c: string) => c === " " || c === "\t" || c === "\r";
  const readQuoted = (): string => {
    i++; // opening quote
    let out = "";
    while (i < n && src[i] !== '"') {
      if (src[i] === "\\" && i + 1 < n) i++;
      out += src[i++];
    }
    if (i >= n) throw new DslSyntaxError("unterminated quote");
    i++; // closing quote
    return out;
  };
  while (i < n) {
    const c = src[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (src.startsWith("//", i)) break;
    if (toks.length === 0 && /^[+\-=](?=\s|$)/.test(src.slice(i))) {
      toks.push({ t: "sym", v: c });
      i++;
      continue;
    }
    if (c === '"') {
      toks.push({ t: "str", v: readQuoted() });
      continue;
    }
    if (c === ",") {
      toks.push({ t: "comma" });
      i++;
      continue;
    }
    if (src.startsWith("<->", i)) {
      toks.push({ t: "both" });
      i += 3;
      continue;
    }
    if (src.startsWith("->", i)) {
      toks.push({ t: "arrow" });
      i += 2;
      continue;
    }
    if (c === "#") {
      const m = src.slice(i).match(/^#(\d+)~>#(\d+)/) ;
      if (m) {
        toks.push({ t: "ref", v: `arrow #${m[1]} -> #${m[2]}` });
        i += m[0].length;
        continue;
      }
      const h = src.slice(i).match(/^#(\d+)/);
      if (h) {
        toks.push({ t: "ref", v: `#${h[1]}` });
        i += h[0].length;
        continue;
      }
    }
    // word, or key=value
    let j = i;
    while (j < n && !isSpace(src[j]) && src[j] !== "," && src[j] !== '"' && src[j] !== "=" && !src.startsWith("->", j) && !src.startsWith("<->", j)) j++;
    if (src[j] === "=" && j > i) {
      const k = src.slice(i, j);
      i = j + 1;
      if (src[i] === '"') toks.push({ t: "kv", k, v: readQuoted() });
      else {
        let e = i;
        while (e < n && !isSpace(src[e]) && src[e] !== ",") e++;
        toks.push({ t: "kv", k, v: src.slice(i, e) });
        i = e;
      }
      continue;
    }
    if (j === i) throw new DslSyntaxError(`unexpected "${c}"`);
    toks.push({ t: "word", v: src.slice(i, j) });
    i = j;
  }
  return toks;
}

// ───────────────────────────── parser / compiler ─────────────────────────────

/** Refs and bare/quoted names between commas → list of reference strings. */
function termsOf(toks: Tok[]): { terms: string[]; kvs: Array<{ k: string; v: string }> } {
  const terms: string[] = [];
  const kvs: Array<{ k: string; v: string }> = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) terms.push(run.join(" "));
    run = [];
  };
  for (const t of toks) {
    if (t.t === "word") run.push(t.v);
    else if (t.t === "comma") flush();
    else if (t.t === "str" || t.t === "ref") {
      flush();
      terms.push(t.v);
    } else if (t.t === "kv") {
      flush();
      kvs.push({ k: t.k, v: t.v });
    } else throw new DslSyntaxError(`unexpected ${t.t === "arrow" || t.t === "both" ? '"->"' : "symbol"} here`);
  }
  flush();
  return { terms, kvs };
}

function parseValue(key: string, raw: string, kind: Kind): unknown {
  if (kind === "str") return raw;
  if (kind === "bool") {
    if (/^(?:1|true|on|yes)$/i.test(raw)) return true;
    if (/^(?:0|false|off|no)$/i.test(raw)) return false;
    throw new DslSyntaxError(`${key}= expects on/off`);
  }
  if (kind === "num" || kind === "int") {
    const v = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(v)) throw new DslSyntaxError(`${key}= expects a number, got "${raw}"`);
    return kind === "int" ? Math.round(v) : v;
  }
  const lower = raw.toLowerCase();
  const hit = kind.find((o) => o === lower || o === lower.replace(/-/g, "_"));
  if (!hit) throw new DslSyntaxError(`${key}= must be one of ${kind.join(", ")}`);
  return hit;
}

/** Writes every key=value onto the command (placement keys, `to=`, and the ordinary keys). */
function applyKvs(cmd: Record<string, unknown>, kvs: Array<{ k: string; v: string }>) {
  for (const { k, v } of kvs) {
    const key = k.toLowerCase();
    if (PLACEMENT[key]) {
      cmd.position = PLACEMENT[key];
      cmd.relative_to = v;
    } else if (key === "to") {
      // `align … to=left`, `shape … to=ellipse`
      if (cmd.action === "align") cmd.align = parseValue(key, v, ["left", "center", "right", "top", "middle", "bottom"]);
      else if (cmd.action === "change_type") cmd.shape = parseValue(key, v, ["rectangle", "ellipse", "diamond"]);
      else throw new DslSyntaxError("to= is only for align and shape");
    } else {
      const spec = KEYS[key];
      if (!spec) throw new DslSyntaxError(`unknown option "${k}="`);
      cmd[spec.field] = parseValue(key, v, spec.kind);
    }
  }
}

const needTargets = (terms: string[], what: string) => {
  if (!terms.length) throw new DslSyntaxError(`${what} needs something to act on`);
};

/** Compiles one statement (never a blank/comment line) into zero or more commands. */
function compileStatement(toks: Tok[]): LlmCommand[] {
  const head = toks[0];

  // connect: contains -> or <->
  if (toks.some((t) => t.t === "arrow" || t.t === "both")) {
    const segments: Tok[][] = [[]];
    const ops: Array<"arrow" | "both"> = [];
    const tail: Tok[] = [];
    for (const t of toks) {
      if (t.t === "arrow" || t.t === "both") {
        segments.push([]);
        ops.push(t.t);
      } else if (t.t === "kv") tail.push(t);
      else segments[segments.length - 1].push(t);
    }
    const lists = segments.map((s) => termsOf(s).terms);
    if (lists.some((l) => !l.length)) throw new DslSyntaxError("an arrow needs something on both sides");
    const { kvs } = termsOf(tail);
    const out: LlmCommand[] = [];
    for (let i = 0; i < ops.length; i++) {
      const cmd: Record<string, unknown> = { action: "connect", from: lists[i], to: lists[i + 1] };
      if (ops[i] === "both") cmd.both_ways = true;
      applyKvs(cmd, kvs);
      out.push(cmd as unknown as LlmCommand);
    }
    return out;
  }

  if (head.t === "sym") {
    const rest = toks.slice(1);
    if (head.v === "+") {
      let shape: string | undefined;
      let body = rest;
      if (rest[0]?.t === "word" && rest[1]?.t !== "comma") {
        const w = rest[0].v.toLowerCase();
        const s = SHAPE_ALIAS[w] ?? w;
        if ((SHAPES as readonly string[]).includes(s)) {
          shape = s;
          body = rest.slice(1);
        }
      }
      // Labels are quoted. A bare "#3" or a stray word next to a quoted label is a mistake (usually the canvas listing
      // copied into the answer: `"A" inside #3`), not another box called "#3" or "Inside".
      if (body.some((t) => t.t === "ref")) throw new DslSyntaxError('to put something inside #N write in=#N');
      const stray = body.find((t) => t.t === "word");
      if (stray && body.some((t) => t.t === "str")) throw new DslSyntaxError(`unexpected word "${stray.v}" (options are key=value, e.g. in=#3)`);
      const { terms, kvs } = termsOf(body);
      const cmd: Record<string, unknown> = { action: "create" };
      if (shape) cmd.shape = shape;
      if (terms.length) cmd.labels = terms;
      applyKvs(cmd, kvs);
      return [cmd as unknown as LlmCommand];
    }
    const { terms, kvs } = termsOf(rest);
    needTargets(terms, head.v === "-" ? "delete" : "relabel");
    const cmd: Record<string, unknown> = { action: head.v === "-" ? "delete" : "relabel", targets: terms };
    applyKvs(cmd, kvs);
    if (cmd.action === "relabel" && typeof cmd.text !== "string") throw new DslSyntaxError('relabel needs text="…"');
    return [cmd as unknown as LlmCommand];
  }

  if (head.t === "word") {
    const action = HEADS[head.v.toLowerCase()];
    if (!action) throw new DslSyntaxError(`unknown command "${head.v}"`);
    const { terms, kvs } = termsOf(toks.slice(1));
    const cmd: Record<string, unknown> = { action };
    if ((action === "undo" || action === "redo") && terms.length === 1 && /^\d+$/.test(terms[0])) {
      cmd.times = Number(terms[0]);
      terms.length = 0;
    }
    if (terms.length) {
      if (NO_TARGETS.has(action)) throw new DslSyntaxError(`${head.v} takes no targets`);
      cmd.targets = terms;
    } else if (!NO_TARGETS.has(action) && action !== "frame") throw new DslSyntaxError(`${head.v} needs something to act on`);
    applyKvs(cmd, kvs);
    if (action === "nudge" && !cmd.position) throw new DslSyntaxError("nudge needs dir=left|right|above|below");
    if (action === "move" && !cmd.position && cmd.x === undefined && cmd.y === undefined) throw new DslSyntaxError("mv needs a place: right=#N, in=#N, x=…");
    if (action === "arrange" && !cmd.layout) throw new DslSyntaxError("arrange needs layout=row|column");
    if (action === "align" && !cmd.align) throw new DslSyntaxError("align needs to=left|center|right|top|middle|bottom");
    if ((action === "distribute" || action === "flip") && !cmd.axis) throw new DslSyntaxError(`${head.v} needs axis=horizontal|vertical`);
    if (action === "resize" && typeof cmd.factor !== "number") throw new DslSyntaxError("scale needs factor=…");
    if (action === "change_type" && !cmd.shape) throw new DslSyntaxError("shape needs to=rectangle|ellipse|diamond");
    return [cmd as unknown as LlmCommand];
  }
  throw new DslSyntaxError("a statement starts with + - = a command, or a connection like A -> B");
}

/** Compiles one line. Returns null for blank lines and comments. */
export function compileLine(line: string): LlmCommand[] | null {
  const toks = tokenize(line);
  if (!toks.length) return null;
  return compileStatement(toks);
}

/** Compiles a whole program; bad lines are reported and skipped, never fatal. */
export function compileDsl(text: string): DslResult {
  const commands: LlmCommand[] = [];
  const errors: DslError[] = [];
  const lines = text.replace(/```[a-z]*/gi, "").split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line || /^none$/i.test(line)) return;
    try {
      const out = compileLine(line);
      if (out) commands.push(...out);
    } catch (e) {
      if (!(e instanceof DslSyntaxError)) throw e;
      errors.push({ line: idx + 1, text: line, message: e.message });
    }
  });
  return { commands, errors };
}

// ───────────────────────────── printer ─────────────────────────────

const WORDLIKE = /^[A-Za-z0-9_.:%/+-]+$/;
const SPECIAL_REFS = /^(?:it|them|selection|selected|all|all:(?:rectangle|ellipse|diamond|text|arrow))$/i;

const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** A target/label as it appears in a term list. */
function printTerm(s: string, label = false): string {
  const arrow = s.match(/^arrow\s*#(\d+)\s*(?:->|→)\s*#(\d+)$/i);
  if (arrow) return `#${arrow[1]}~>#${arrow[2]}`;
  if (/^#\d+$/.test(s)) return s;
  if (!label && SPECIAL_REFS.test(s)) return s.toLowerCase();
  return quote(s);
}
/** A value on the right of `=`. */
function printValue(v: unknown): string {
  const s = String(v);
  return WORDLIKE.test(s) || /^#[0-9A-Fa-f]{3,8}$/.test(s) ? s : quote(s);
}

/** Fields written by key=value, in a stable order. */
const KV_ORDER = ["color", "part", "fill", "stroke", "textcolor", "fillstyle", "line", "weight", "rough", "opacity", "edges", "size", "font", "talign", "valign", "w", "h", "x", "y", "angle", "start", "end", "arrowtype", "link", "nofill"];

function styleKvs(c: LlmCommand): string[] {
  const r = c as unknown as Record<string, unknown>;
  return KV_ORDER.filter((k) => r[KEYS[k].field] !== undefined).map((k) => `${k}=${printValue(r[KEYS[k].field])}`);
}
function placementKv(c: LlmCommand): string[] {
  if (!c.position || !c.relative_to) return [];
  const key = c.position === "inside" ? "in" : c.position;
  return [`${key}=${printValue(c.relative_to).replace(/^"(#\d+)"$/, "$1")}`];
}

/** The DSL line for one command. Throws for a command that can't be expressed. */
export function printCommand(c: LlmCommand): string {
  const targets = (c.targets ?? []).map((t) => printTerm(t)).join(", ");
  const parts: string[] = [];
  switch (c.action) {
    case "create": {
      parts.push("+");
      if (c.shape && c.shape !== "rectangle") parts.push(c.shape);
      if (c.labels?.length) parts.push(c.labels.map((l) => printTerm(l, true)).join(", "));
      if (c.count !== undefined) parts.push(`count=${c.count}`);
      if (c.layout) parts.push(`layout=${c.layout}`);
      parts.push(...placementKv(c), ...styleKvs(c));
      break;
    }
    case "connect": {
      if (!c.from?.length || !c.to?.length) throw new Error("connect needs from and to");
      parts.push(`${c.from.map((t) => printTerm(t)).join(", ")} ${c.both_ways ? "<->" : "->"} ${c.to.map((t) => printTerm(t)).join(", ")}`);
      if (c.arrow_label) parts.push(`label=${printValue(c.arrow_label)}`);
      if (c.stroke_style) parts.push(`line=${c.stroke_style}`);
      break;
    }
    case "delete":
      parts.push("-", targets);
      break;
    case "relabel":
      parts.push("=", targets, ...(c.find ? [`find=${printValue(c.find)}`] : []), `text=${printValue(c.text ?? "")}`);
      break;
    case "style":
      parts.push("set", targets, ...styleKvs(c));
      break;
    case "move":
      parts.push("mv", targets, ...placementKv(c));
      if (c.x !== undefined) parts.push(`x=${c.x}`);
      if (c.y !== undefined) parts.push(`y=${c.y}`);
      break;
    case "nudge":
      parts.push("nudge", targets, `dir=${c.position}`);
      if (c.amount !== undefined) parts.push(`amount=${c.amount}`);
      break;
    case "resize":
      parts.push("scale", targets, `factor=${c.factor}`);
      break;
    case "undo":
    case "redo":
      parts.push(c.action);
      if (c.times !== undefined) parts.push(String(c.times));
      break;
    case "arrange":
      parts.push("arrange", targets, `layout=${c.layout}`);
      break;
    case "change_type":
      parts.push("shape", targets, `to=${c.shape}`);
      break;
    case "duplicate":
      parts.push("dup", targets);
      if (c.count !== undefined) parts.push(`count=${c.count}`);
      break;
    case "align":
      parts.push("align", targets, `to=${c.align}`);
      break;
    case "distribute":
    case "flip":
      parts.push(c.action, targets, `axis=${c.axis}`);
      break;
    case "frame":
      parts.push("frame");
      if (targets) parts.push(targets);
      if (c.name) parts.push(`name=${printValue(c.name)}`);
      break;
    case "canvas":
      parts.push("canvas");
      if (c.background_color) parts.push(`bg=${printValue(c.background_color)}`);
      if (c.grid !== undefined) parts.push(`grid=${c.grid ? "on" : "off"}`);
      if (c.theme) parts.push(`theme=${c.theme}`);
      break;
    default: {
      const head = HEAD_OF[c.action];
      if (!head) throw new Error(`no DSL form for "${c.action}"`);
      parts.push(head);
      if (targets) parts.push(targets);
    }
  }
  return parts.filter(Boolean).join(" ");
}

export const printCommands = (cs: LlmCommand[]) => cs.map(printCommand).join("\n");

/** Reference text for the language-model prompt (kept next to the grammar so they can't drift apart). */
export const DSL_REFERENCE = `OUTPUT FORMAT: a small line language, one statement per line, nothing else (no JSON, no prose, no code fences). Output the single word none if the text is not an instruction for the canvas.

Names: always write labels and element names in double quotes ("Server"). Existing elements are #N from the canvas. An arrow between two elements is #A~>#B (the canvas lists it as "arrow #A -> #B"). Also: it, them, selection, all, all:rectangle, all:arrow.
Lists are comma separated: #1, #2, "Client". Options are key=value; quote values with spaces (label="HTTP request").

Statements:
+ "A", "B"                       create boxes (one per name)           + ellipse "DB"   + diamond "Valid?"   + text "Note"   + arrow …   + frame "Group"
+ "A" in=#7                      create inside #7      (also right=#N left=#N above=#N below=#N)
+ count=3                        three unnamed boxes   (layout=row|column)
"A", "B" -> "C"                  arrows from every left name to every right name; chains work: "A" -> "B" -> "C"
"A" <-> "B"                      arrows in both directions
"A" -> "B" label="JWT" line=dashed
- #3, #4                         delete
= #4~>#1 text="CEK"             change the text of an element or arrow
= #4~>#1 find="old part" text="new part"     replace just that part of the text
set #3, #4 fill=blue line=dashed    style (options below)
mv #5 right=#2                   move beside / in=#2 inside; or mv #5 x=400 y=100
nudge #5 dir=left amount=200     move a little
scale #5 factor=1.4              bigger/smaller (0.7 = smaller)
shape #5 to=ellipse              change type (rectangle, ellipse, diamond)
arrange #1, #2 layout=column     stack (column) or line up (row)
align #1, #2 to=left|center|right|top|middle|bottom      distribute #1, #2, #3 axis=horizontal|vertical      flip #1 axis=horizontal|vertical
dup #3 count=2      group #1, #2      ungroup #1      lock #1      unlock #1      front #1   back #1   forward #1   backward #1
frame #1, #2 name="Backend"      canvas bg=#f8f9fa grid=on theme=dark
select #1      deselect      undo      undo 2      redo      tidy      strays      zoomfit      clear      help

Style options (set, or on a + create): color=red|pink|purple|blue|teal|green|yellow|orange|gray|black|white (part=fill|stroke|text), fill=<css colour> stroke=<css colour> textcolor=<css colour>, nofill=on, fillstyle=hachure|cross-hatch|solid|zigzag, line=solid|dashed|dotted, weight=thin|regular|thick|extra_thick, rough=architect|artist|cartoonist, opacity=0-100, edges=sharp|round, size=<font px>, font=hand|normal|code, talign=left|center|right, valign=top|middle|bottom, w=<px> h=<px> x=<px> y=<px> angle=<deg>, start=<arrowhead> end=<arrowhead> (none arrow bar dot circle circle_outline triangle triangle_outline diamond diamond_outline crowfoot_one crowfoot_many crowfoot_one_or_many), arrowtype=straight|curved|elbow, link=<url>.`;
