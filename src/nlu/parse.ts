import {
  ANY_SHAPE_WORDS,
  COLOR_WORDS,
  CREATE_VERBS,
  SHAPE_WORDS,
  VERBS,
  isCreatableShape,
} from "./lexicon";
import { normalize } from "./normalize";
import type {
  ColorName,
  Command,
  Direction,
  ParseResult,
  Placement,
  Ref,
  ShapeKind,
  StylePatch,
  TargetKind,
} from "./types";

// ───────────────────────────── entry point ─────────────────────────────

export function parse(input: string): ParseResult {
  const s = normalize(input);
  if (!s) return { ok: false, reason: "I didn't hear a command." };
  const commands: Command[] = [];
  for (const clause of splitClauses(s)) {
    const parsed = parseClause(clause);
    if (!parsed) return { ok: false, reason: `I didn't understand “${clause}”.` };
    commands.push(...parsed);
  }
  if (commands.length === 0) return { ok: false, reason: "I didn't hear a command." };
  return { ok: true, commands, confident: isConfident(s, commands) };
}

/**
 * The rules are reliable for plain commands but only guess at containment
 * ("inside", "for X", "X's Y") and at labels taken from leftover words.
 * Those cases should go to the language model when one is configured.
 */
function isConfident(s: string, commands: Command[]): boolean {
  if (/\b(?:inside|within|into|in the)\b|\w's\b/.test(s)) return false;
  if (/\bfor (?!me\b)\w/.test(s)) return false;
  return !commands.some((c) => c.type === "create" && c.implicitLabel);
}

// ───────────────────────────── clause splitting ─────────────────────────────

const JOINERS = new Set([",", "and", "then", "also"]);

/** Speech models often hear "write" as "right" (or "rite"/"wright"); a command can't start with "right". */
const WRITE_HOMOPHONES = new Set(["right", "rite", "wright", "writes", "wrote"]);
const isWriteHomophone = (tokens: string[], i: number) =>
  WRITE_HOMOPHONES.has(tokens[i]) && tokens[i + 1] !== undefined && !["of", "side", "hand", "now", "away"].includes(tokens[i + 1]);

function startsCommand(tokens: string[], i: number): boolean {
  const t = tokens[i];
  if (isWriteHomophone(tokens, i)) return true;
  if (t === "arrow" && tokens[i + 1] === "from") return true;
  if (t === "get") return tokens[i + 1] === "rid";
  if (t === "go") return tokens[i + 1] === "back";
  if (t === "start") return tokens[i + 1] === "over";
  if (t === "give") return tokens[i + 1] === "me";
  return VERBS.has(t);
}

/** Splits "add a box called login and connect them, then make it red" into clauses. */
export function splitClauses(s: string): string[] {
  const tokens = s.split(" ");
  const clauses: string[][] = [[]];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (JOINERS.has(t)) {
      let j = i;
      let sawThen = false;
      while (j < tokens.length && JOINERS.has(tokens[j])) {
        if (tokens[j] === "then") sawThen = true;
        j++;
      }
      if (j < tokens.length && (sawThen || startsCommand(tokens, j))) {
        if (clauses[clauses.length - 1].length) clauses.push([]);
        i = j - 1;
        continue;
      }
    }
    clauses[clauses.length - 1].push(t);
  }
  const cleaned = clauses
    .map((c) => trimCommas(c.join(" ")))
    .filter((c) => c.length > 0)
    .map((c) => {
      const words = c.split(" ");
      return isWriteHomophone(words, 0) ? ["write", ...words.slice(1)].join(" ") : c;
    });

  // A clause without a verb inherits the verb of the previous clause:
  // "delete 2 then 3" -> "delete 2", "delete 3".
  for (let k = 1; k < cleaned.length; k++) {
    const first = cleaned[k].split(" ");
    if (!startsCommand(first, 0)) {
      const prevVerb = verbPhrase(cleaned[k - 1]);
      if (prevVerb) cleaned[k] = `${prevVerb} ${cleaned[k]}`;
    }
  }
  return cleaned;
}

function verbPhrase(clause: string): string | null {
  const m = clause.match(/^(get rid of|go back|start over|give me|\w+)/);
  if (!m) return null;
  return startsCommand(clause.split(" "), 0) ? m[1] : null;
}

const trimCommas = (s: string) => s.replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s+/g, " ");

// ───────────────────────────── clause parsing ─────────────────────────────

function parseClause(c: string): Command[] | null {
  let m: RegExpMatchArray | null;

  // History
  if ((m = c.match(/^(?:undo|go back|revert)(?: that| it| the last (?:one|change|step|thing))?(?: (\d+) times| (twice))?$/))) {
    return [{ type: "undo", times: m[1] ? Number(m[1]) : m[2] ? 2 : 1 }];
  }
  if ((m = c.match(/^redo(?: that| it)?(?: (\d+) times| (twice))?$/))) {
    return [{ type: "redo", times: m[1] ? Number(m[1]) : m[2] ? 2 : 1 }];
  }

  // View
  if (
    /^(?:zoom(?: out)?(?: to)?(?: fit| everything| all| the whole (?:thing|diagram|canvas))?|fit(?: to)?(?: the)? (?:screen|everything|all|canvas|diagram)|show (?:me )?(?:everything|it all|the whole (?:thing|diagram|canvas)))$/.test(
      c,
    )
  ) {
    return [{ type: "zoomToFit" }];
  }

  // Canvas-wide settings
  if (/^(?:switch to |use |turn on |go )?(dark|light)(?: mode| theme)?$/.test(c)) {
    return [{ type: "canvas", theme: c.includes("dark") ? "dark" : "light" }];
  }
  if ((m = c.match(/^(show|hide|turn on|turn off|enable|disable)(?: the)? grid$/))) {
    return [{ type: "canvas", grid: /show|on|enable/.test(m[1]) }];
  }

  // Excalidraw actions on shapes
  if ((m = c.match(/^(group|ungroup|lock|unlock) (.+)$/))) {
    const target = parseRef(m[2]);
    if (!target) return null;
    if (m[1] === "lock" || m[1] === "unlock") return [{ type: "lock", target, locked: m[1] === "lock" }];
    return [{ type: m[1] as "group" | "ungroup", target }];
  }
  if ((m = c.match(/^(?:duplicate|copy|clone) (.+?)(?: (\d+) times| (twice))?$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "duplicate", target, count: m[2] ? Number(m[2]) : m[3] ? 2 : 1 }] : null;
  }
  if ((m = c.match(/^(?:bring|move|put) (.+?) (?:to the )?(front|forward|to the top)$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "layer", target, to: m[2] === "forward" ? "forward" : "front" }] : null;
  }
  if ((m = c.match(/^(?:send|move|put) (.+?) (?:to the )?(back|backward|backwards|behind|to the bottom)$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "layer", target, to: /backward/.test(m[2]) ? "backward" : "back" }] : null;
  }
  if ((m = c.match(/^(?:make|turn|change|convert) (.+?) (?:into |to )?(?:a |an )?(box|rectangle|square|circle|ellipse|oval|diamond|rhombus)$/))) {
    // "make a red circle" creates; only "make DB a circle" / "turn it into a diamond" changes type
    const target = /^(?:a|an|another|one|some|new|\d+)\b/.test(m[1]) ? null : parseRef(m[1]);
    const shape = SHAPE_WORDS[m[2]];
    if (target && (shape === "rectangle" || shape === "ellipse" || shape === "diamond")) return [{ type: "changeType", target, shape }];
  }
  if ((m = c.match(/^align (.+?) (?:to the |by their |on the )?(left|right|top|bottom|center|centre|middle)(?: edges?| sides?)?$/))) {
    const target = parseRef(m[1]);
    const edge = m[2] === "centre" ? "center" : (m[2] as "left" | "right" | "top" | "bottom" | "center" | "middle");
    return target ? [{ type: "align", target, edge }] : null;
  }
  if ((m = c.match(/^(?:distribute|space(?: out)?) (.+?)(?: evenly)?(?: (horizontally|vertically))?(?: evenly)?$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "distribute", target, axis: m[2] === "vertically" ? "vertical" : "horizontal" }] : null;
  }
  if ((m = c.match(/^flip (.+?)(?: (horizontally|vertically))?$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "flip", target, axis: m[2] === "vertically" ? "vertical" : "horizontal" }] : null;
  }

  // Whole-diagram auto layout
  if (
    /^(?:tidy|clean|neaten)(?: it)?(?: up)?(?: the)?(?: (?:diagram|layout|canvas|drawing|board|everything))?$|^(?:auto ?layout|auto arrange|arrange (?:it|everything|the diagram|the drawing)(?: nicely)?|organi[sz]e (?:it|everything|the diagram))$/.test(
      c,
    )
  ) {
    return [{ type: "tidy" }];
  }

  // Stack / line up: "put client and gateway below each other", "line up 2, 3 and 4"
  if (
    (m = c.match(
      /^(?:move|put|place|arrange|stack|align|line up|set) (.+?) (below each other|under each other|on top of each other|one (?:below|under|above) the other|vertically|in a column|in a stack|side by side|next to each other|beside each other|in a row|horizontally|in a line)$/,
    ))
  ) {
    const target = parseRef(m[1]);
    const layout = /side by side|next to|beside|row|horizontal|line/.test(m[2]) ? "row" : "column";
    return target ? [{ type: "arrange", target, layout }] : null;
  }
  if ((m = c.match(/^(?:line up|stack|align) (.+)$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "arrange", target, layout: c.startsWith("line up") ? "row" : "column" }] : null;
  }

  // Help
  if (/^(?:help|what can i say|commands|show (?:me )?(?:the )?(?:help|commands))$/.test(c)) {
    return [{ type: "help" }];
  }

  // Clear everything (confirmed before running)
  if (
    /^(?:clear(?: the)?(?: (?:canvas|board|screen|drawing|everything|all))?|start over|(?:delete|remove|erase|get rid of) (?:everything|it all|all of it|all|all shapes|all elements|the whole (?:thing|canvas|drawing|diagram)))$/.test(
      c,
    )
  ) {
    return [{ type: "clear" }];
  }

  // Selection
  if (/^(?:deselect|unselect)(?: all| everything| it)?$|^clear(?: the)? selection$|^select nothing$/.test(c)) {
    return [{ type: "deselect" }];
  }
  if ((m = c.match(/^(?:select|pick|highlight|choose) (.+)$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "select", target }] : null;
  }

  // Delete
  if ((m = c.match(/^(?:delete|remove|erase|get rid of|trash) (.+)$/))) {
    const target = parseRef(m[1]);
    return target ? [{ type: "delete", target }] : null;
  }

  // Connect
  const connect = parseConnect(c);
  if (connect) return [connect];

  // Relabel
  const relabel = parseRelabel(c);
  if (relabel) return [relabel];

  // Resize
  const resize = parseResize(c);
  if (resize) return [resize];

  // Create (before move/style, because "make a box" / "put a circle" are creates)
  const verb = c.split(" ")[0];
  const rest = c.slice(verb.length).trim();
  const restAfterGiveMe = verb === "give" ? rest.replace(/^me\s+/, "") : rest;
  if (CREATE_VERBS.has(verb) || verb === "write") {
    const strictObject = verb === "make" || verb === "put" || verb === "place";
    if (verb === "write") {
      return restAfterGiveMe ? [createText(restAfterGiveMe)] : null;
    }
    if (!strictObject || looksLikeNewObject(restAfterGiveMe)) {
      const create = parseCreate(restAfterGiveMe, verb === "add" || verb === "create");
      if (create) return [create];
      if (!strictObject) return null;
    }
  }

  // Move / nudge
  if (["move", "shift", "drag", "push", "put", "place"].includes(verb)) {
    const mv = parseMove(rest);
    if (mv) return [mv];
    return null;
  }

  // Style
  if (["make", "turn", "color", "paint", "fill", "change", "set"].includes(verb)) {
    return parseStyle(verb, rest);
  }

  return null;
}

// ───────────────────────────── references ─────────────────────────────

const SINGULAR_PRONOUNS = /^(?:it|that|this|this one|that one|the one|the same(?: one)?|same one|it again)$/;
const PLURAL_PRONOUNS =
  /^(?:them|those|these|both|both of them|them both|all of them|the two|those two|these two|the two of them)$/;
const HANDLE_RE =
  /^(?:(?:box|shape|number|item|element|node|card|circle|ellipse|diamond|rectangle|square|oval|text|note|block)\s+)?(?:number\s+)?(\d+)$/;

/** Parses a spoken reference. Returns null when nothing usable is left. */
export function parseRef(raw: string): Ref | null {
  let s = trimCommas(raw)
    .replace(/^(?:on |onto |to |into |from |of )/, "")
    .trim();
  if (!s) return null;

  if (SINGULAR_PRONOUNS.test(s)) return { kind: "pronoun", plural: false };
  if (PLURAL_PRONOUNS.test(s)) return { kind: "pronoun", plural: true };
  if (/^(?:the )?(?:selection|selected(?: ones?| shapes?| elements?| items?)?|what i selected)$/.test(s)) {
    return { kind: "selection" };
  }

  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(?:all|every|each)(?: of)?(?: the)? ?(\w+)?$/))) {
    if (!m[1] || ["of", "it", "everything", "things", "shapes", "elements", "items"].includes(m[1])) return { kind: "all" };
    const shape = SHAPE_WORDS[m[1]];
    if (shape) return { kind: "all", shape };
  }
  if (s === "everything") return { kind: "all" };

  // Lists: "2 and 3", "login, dashboard and error"
  if (/ and |,/.test(s)) {
    const parts = s
      .split(/ and |,/)
      .map((p) => p.trim())
      .filter(Boolean);
    const items = parts.map(parseRef).filter((r): r is Ref => r !== null);
    if (items.length >= 2) return { kind: "list", items, raw: s.replace(/^(?:the|a|an) /, "") };
  }

  s = s.replace(/^(?:the|a|an) /, "");
  if ((m = s.match(HANDLE_RE))) return { kind: "handle", n: Number(m[1]) };

  let ordinal: "first" | "last" | undefined;
  if (/\b(?:last|latest|newest|new|previous|recent)\b/.test(s) || /\bi just (?:made|drew|added|created)\b/.test(s)) {
    ordinal = "last";
  } else if (/\bfirst\b/.test(s)) {
    ordinal = "first";
  }

  let shape: TargetKind | undefined;
  let color: ColorName | undefined;
  const labelWords: string[] = [];
  for (const w of s.split(" ")) {
    if (w in SHAPE_WORDS) {
      shape = shape ?? SHAPE_WORDS[w];
    } else if (w in COLOR_WORDS) {
      color = color ?? COLOR_WORDS[w];
    } else if (
      ANY_SHAPE_WORDS.has(w) ||
      REF_STOPWORDS.has(w)
    ) {
      continue;
    } else {
      labelWords.push(w);
    }
  }
  const label = labelWords.join(" ").trim() || undefined;
  if (!shape && !color && !label && !ordinal) return null;
  return { kind: "desc", shape, color, label, ordinal };
}

const REF_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "called",
  "named",
  "labeled",
  "label",
  "titled",
  "with",
  "that",
  "says",
  "saying",
  "which",
  "is",
  "last",
  "latest",
  "newest",
  "new",
  "previous",
  "recent",
  "first",
  "i",
  "just",
  "made",
  "drew",
  "added",
  "created",
  "text",
  "word",
]);

// ───────────────────────────── placement ─────────────────────────────

interface PlacementHit {
  start: number; // token index where the placement phrase starts
  dir: Direction;
  refText: string; // may be ""
}

const PLACEMENT_PHRASES: Array<{ words: string[]; dir: Direction; takesRef: "required" | "optional" | "none" }> = [
  { words: ["to", "the", "right", "of"], dir: "right", takesRef: "required" },
  { words: ["to", "the", "left", "of"], dir: "left", takesRef: "required" },
  { words: ["on", "the", "right", "of"], dir: "right", takesRef: "required" },
  { words: ["on", "the", "left", "of"], dir: "left", takesRef: "required" },
  { words: ["right", "of"], dir: "right", takesRef: "required" },
  { words: ["left", "of"], dir: "left", takesRef: "required" },
  { words: ["on", "top", "of"], dir: "above", takesRef: "required" },
  { words: ["next", "to"], dir: "right", takesRef: "required" },
  { words: ["beside"], dir: "right", takesRef: "required" },
  { words: ["after"], dir: "right", takesRef: "required" },
  { words: ["before"], dir: "left", takesRef: "required" },
  { words: ["to", "the", "right"], dir: "right", takesRef: "none" },
  { words: ["to", "the", "left"], dir: "left", takesRef: "none" },
  { words: ["on", "the", "right"], dir: "right", takesRef: "none" },
  { words: ["on", "the", "left"], dir: "left", takesRef: "none" },
  { words: ["above"], dir: "above", takesRef: "optional" },
  { words: ["below"], dir: "below", takesRef: "optional" },
  { words: ["under"], dir: "below", takesRef: "optional" },
  { words: ["underneath"], dir: "below", takesRef: "optional" },
  { words: ["beneath"], dir: "below", takesRef: "optional" },
];

function findPlacement(tokens: string[]): PlacementHit | null {
  for (let i = 0; i < tokens.length; i++) {
    for (const p of PLACEMENT_PHRASES) {
      if (p.words.every((w, k) => tokens[i + k] === w)) {
        const after = tokens.slice(i + p.words.length).join(" ").trim();
        if (p.takesRef === "required" && !after) continue;
        return { start: i, dir: p.dir, refText: p.takesRef === "none" ? "" : after };
      }
    }
  }
  return null;
}

function placementFrom(hit: PlacementHit): Placement | null {
  if (!hit.refText) return { dir: hit.dir };
  const of = parseRef(hit.refText);
  return of ? { dir: hit.dir, of } : null;
}

// ───────────────────────────── create ─────────────────────────────

const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, another: 1, one: 1, new: 1 };
const LABEL_MARKERS = [
  ["that", "says"],
  ["which", "says"],
  ["that", "reads"],
  ["with", "the", "text"],
  ["with", "text"],
  ["with", "the", "label"],
  ["with", "label"],
  ["called"],
  ["named"],
  ["labeled"],
  ["titled"],
  ["saying"],
  ["reading"],
];
const CREATE_SKIP = new Set(["big", "small", "large", "little", "simple", "plain", "more", "of", "some", "few", "couple", "other"]);

function looksLikeNewObject(rest: string): boolean {
  const tokens = rest.split(" ");
  const first = tokens[0];
  if (!(first in COUNT_WORDS) && !/^\d+$/.test(first) && !["some", "few", "couple"].includes(first)) return false;
  return tokens.slice(0, 6).some((t) => t in SHAPE_WORDS && SHAPE_WORDS[t] !== "arrow");
}

function parseCreate(rest: string, allowBareLabel: boolean): Command | null {
  let tokens = rest.split(" ").filter(Boolean);
  if (!tokens.length) return null;

  // Layout suffix
  let layout: "row" | "column" = "row";
  const joined = tokens.join(" ");
  const layoutMatch = joined.match(/ (?:in a (row|column|line|stack)|(horizontally|vertically|side by side|stacked))$/);
  if (layoutMatch) {
    const word = layoutMatch[1] ?? layoutMatch[2];
    layout = word === "column" || word === "stack" || word === "vertically" || word === "stacked" ? "column" : "row";
    tokens = joined.slice(0, layoutMatch.index).split(" ");
  }

  // Placement
  let placement: Placement | undefined;
  const hit = findPlacement(tokens);
  if (hit) {
    const p = placementFrom(hit);
    if (!p) return null;
    placement = p;
    tokens = tokens.slice(0, hit.start);
  }

  // Label clause
  let labelText = "";
  for (let i = 0; i < tokens.length && !labelText; i++) {
    for (const marker of LABEL_MARKERS) {
      if (marker.every((w, k) => tokens[i + k] === w)) {
        labelText = tokens.slice(i + marker.length).join(" ");
        tokens = tokens.slice(0, i);
        break;
      }
    }
  }

  // Head: count, colours, style words, shape, pre-shape label words
  let count: number | undefined;
  let shape: ShapeKind | undefined;
  let pluralShape = false;
  const style: StylePatch = {};
  const preLabel: string[] = [];
  const postShape: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (shape) {
      if (shape !== "text" && t in COLOR_WORDS) style.color = { name: COLOR_WORDS[t], target: "auto" };
      else if (shape !== "text" && (t === "dashed" || t === "dotted")) style.strokeStyle = t;
      else postShape.push(t);
      continue;
    }
    if (count === undefined && t in COUNT_WORDS) count = COUNT_WORDS[t];
    else if (count === undefined && /^\d+$/.test(t)) count = Number(t);
    else if (t === "couple") count = 2;
    else if (t === "few") count = 3;
    else if (t in COLOR_WORDS) style.color = { name: COLOR_WORDS[t], target: "auto" };
    else if (t === "dashed" || t === "dotted") style.strokeStyle = t;
    else if (t === "thick" || t === "bold") style.strokeWidth = "thick";
    else if (t in SHAPE_WORDS) {
      const k = SHAPE_WORDS[t];
      if (!isCreatableShape(k)) return null;
      // "line" is a plain line in Excalidraw; "arrow"/"connector" an arrow
      shape = t === "line" || t === "lines" ? "line" : (k as ShapeKind);
      pluralShape = t.endsWith("s") && t !== "box" && t !== "rhombus" ? true : t === "boxes";
    } else if (!CREATE_SKIP.has(t) && t !== "a" && t !== "an") preLabel.push(t);
  }

  let implicitLabel = false;
  if (!shape) {
    // "add login" -> a box labelled login (only for explicit add/create)
    if (!allowBareLabel || !preLabel.length || labelText) return null;
    shape = "rectangle";
    implicitLabel = true;
  }

  if (!labelText && postShape.length) {
    labelText = postShape.join(" ");
    implicitLabel = shape !== "text"; // "add text hello" is explicit enough
  }
  if (!labelText && preLabel.length) {
    labelText = preLabel.join(" ");
    implicitLabel ||= preLabel.length > 1;
  }

  let labels: string[] = [];
  if (labelText) {
    const parts = labelText
      .split(/ , | and |,/)
      .map((p) => p.trim())
      .filter(Boolean);
    const wantMany = (count ?? 1) > 1 || pluralShape;
    labels = wantMany && parts.length > 1 ? parts : [labelText.replace(/ , /g, ", ")];
  }
  if (count === undefined) count = pluralShape ? Math.max(labels.length, 2) : Math.max(labels.length, 1);

  return {
    type: "create",
    shape,
    count,
    labels: labels.map(prettyLabel),
    style: Object.keys(style).length ? style : undefined,
    placement,
    layout,
    ...(implicitLabel ? { implicitLabel } : {}),
  };
}

function createText(text: string): Command {
  return { type: "create", shape: "text", count: 1, labels: [prettyLabel(text)], layout: "row" };
}

export function prettyLabel(s: string): string {
  const t = s.replace(/ , /g, ", ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ───────────────────────────── connect ─────────────────────────────

function parseConnect(c: string): Command | null {
  let m: RegExpMatchArray | null;
  let style: StylePatch | undefined;
  let body: string | null = null;
  let label: string | undefined;

  // "draw a dashed arrow from X to Y", "arrow between X and Y"
  if (
    (m = c.match(
      /^(?:(?:draw|add|create|make|put|insert) )?(?:an? |another )?((?:dashed|dotted|thick|red|blue|green|black|gray|orange|purple|pink|yellow|teal) )*(?:arrow|line|connection|connector|link) (from .+|between .+)$/,
    ))
  ) {
    const words = (m[1] ?? "").trim();
    const prefix = c.match(/^(?:(?:draw|add|create|make|put|insert) )?(?:an? |another )?((?:\w+ )*?)(?:arrow|line|connection|connector|link) /);
    style = styleFromWords((prefix?.[1] ?? words).trim().split(" ").filter(Boolean));
    body = m[2];
    const between = body.match(/^between (.+?) and (.+)$/);
    if (between) body = `${between[1]} to ${between[2]}`;
    else body = body.replace(/^from /, "");
  } else if ((m = c.match(/^(?:connect|link|join|attach)(?: up)? (.+)$/))) {
    body = m[1];
    const st = body.match(/^(.+?) with an? (dashed|dotted|thick) (?:arrow|line)$/);
    if (st) {
      body = st[1];
      style = styleFromWords([st[2]]);
    }
  }
  if (!body) return null;

  let bothWays = false;
  const bw = body.match(/^(.+?) (?:both ways|both directions|in both directions|two ways|two way|bidirectionally|back and forth)$/);
  if (bw) {
    body = bw[1];
    bothWays = true;
  }

  const lab = body.match(/^(.+?) (?:with (?:the )?label|labeled|called|saying) (.+)$/);
  if (lab) {
    body = lab[1];
    label = prettyLabel(lab[2]);
  }

  let parts: string[];
  if (/ to /.test(body)) parts = body.split(/ to /);
  else if (/ with /.test(body)) parts = body.split(/ with /);
  else if (/ and /.test(body) && body.split(/ and /).length === 2) parts = body.split(/ and /);
  else parts = [body];

  if (parts.length > 1) parts[0] = parts[0].replace(/ back$/, "");
  const chain = parts.map((p) => parseRef(p.trim()));
  if (chain.some((r) => r === null)) return null;
  return { type: "connect", chain: chain as Ref[], label, style, ...(bothWays ? { bothWays } : {}) };
}

// ───────────────────────────── relabel ─────────────────────────────

function parseRelabel(c: string): Command | null {
  let m: RegExpMatchArray | null;

  if ((m = c.match(/^(?:change|set|update|edit) (?:the )?(?:text|label|name|title|caption) (?:of|on|for|in) (.+?) to (.+)$/))) {
    return relabel(m[1], m[2]);
  }
  if ((m = c.match(/^(?:change|set|update|edit) (.+?)(?: 's)? (?:text|label|name|title) to (.+)$/))) {
    return relabel(m[1], m[2]);
  }
  if ((m = c.match(/^(?:write|type|put) (.+) (?:in|on|inside|into) (.+)$/))) {
    const target = parseRef(m[2]);
    if (target && target.kind !== "desc") return { type: "relabel", target, text: prettyLabel(m[1]) };
    if (target && target.kind === "desc" && (target.shape || target.label)) {
      return { type: "relabel", target, text: prettyLabel(m[1]) };
    }
  }
  if ((m = c.match(/^(?:rename|relabel|retitle) (.+?) (?:to|as) (.+)$/))) return relabel(m[1], m[2]);
  if ((m = c.match(/^(?:label|call|name|title) (.+?) as (.+)$/))) return relabel(m[1], m[2]);
  if ((m = c.match(/^(?:rename|relabel|label|call|name|title) (.+)$/))) {
    const split = splitRefAndText(m[1].split(" "));
    if (split) return relabel(split[0], split[1]);
  }
  // "change X to Y" where Y is not a style word -> rename
  if ((m = c.match(/^(?:change|set) (.+?) to (.+)$/))) {
    const tail = m[2].split(" ");
    if (!tail.some((t) => t in COLOR_WORDS || STYLE_WORDS.has(t))) return relabel(m[1], m[2]);
  }
  return null;
}

function relabel(refText: string, text: string): Command | null {
  const target = parseRef(refText);
  if (!target || !text.trim()) return null;
  return { type: "relabel", target, text: prettyLabel(text) };
}

/** "it retry" -> ["it", "retry"], "box 3 payment" -> ["box 3", "payment"], "the red box done" -> ["the red box", "done"]. */
function splitRefAndText(tokens: string[]): [string, string] | null {
  if (tokens.length < 2) return null;
  const two = tokens.slice(0, 2).join(" ");
  if (SINGULAR_PRONOUNS.test(two) || PLURAL_PRONOUNS.test(two)) return [two, tokens.slice(2).join(" ")];
  if (SINGULAR_PRONOUNS.test(tokens[0]) || PLURAL_PRONOUNS.test(tokens[0])) return [tokens[0], tokens.slice(1).join(" ")];
  if (/^\d+$/.test(tokens[0])) return [tokens[0], tokens.slice(1).join(" ")];
  if (HANDLE_RE.test(two)) return [two, tokens.slice(2).join(" ")];
  if (tokens[0] === "the" || tokens[0] in COLOR_WORDS) {
    const idx = tokens.findIndex((t) => t in SHAPE_WORDS || ANY_SHAPE_WORDS.has(t));
    if (idx > 0 && idx < tokens.length - 1) return [tokens.slice(0, idx + 1).join(" "), tokens.slice(idx + 1).join(" ")];
  }
  return null;
}

// ───────────────────────────── resize ─────────────────────────────

const SIZE_TAILS: Array<[RegExp, number]> = [
  [/ (?:twice as (?:big|large)|double(?: the)? size|2 times (?:bigger|larger|as big))$/, 2],
  [/ (?:half(?: the)? size|half as (?:big|large))$/, 0.5],
  [/ (?:much|a lot) (?:bigger|larger)$/, 1.8],
  [/ (?:much|a lot) smaller$/, 0.55],
  [/ (?:a (?:little|bit|little bit) |slightly )(?:bigger|larger)$/, 1.2],
  [/ (?:a (?:little|bit|little bit) |slightly )smaller$/, 0.85],
  [/ (?:bigger|larger)$/, 1.4],
  [/ (?:smaller|tinier)$/, 0.7],
];

function parseResize(c: string): Command | null {
  let m: RegExpMatchArray | null;
  if ((m = c.match(/^(?:make|scale|resize|size) (.+)$/))) {
    for (const [re, factor] of SIZE_TAILS) {
      const sm = m[1].match(re);
      if (sm) {
        const target = parseRef(m[1].slice(0, sm.index));
        return target ? { type: "resize", target, factor } : null;
      }
    }
    const up = m[1].match(/^(.+) (up|down)$/);
    if (up && c.startsWith("scale")) {
      const target = parseRef(up[1]);
      return target ? { type: "resize", target, factor: up[2] === "up" ? 1.4 : 0.7 } : null;
    }
  }
  if ((m = c.match(/^(?:enlarge|grow) (.+)$/))) {
    const target = parseRef(m[1]);
    return target ? { type: "resize", target, factor: 1.4 } : null;
  }
  if ((m = c.match(/^shrink (.+)$/))) {
    const target = parseRef(m[1]);
    return target ? { type: "resize", target, factor: 0.7 } : null;
  }
  return null;
}

// ───────────────────────────── move ─────────────────────────────

const NUDGE_DIRS: Record<string, Direction> = { left: "left", right: "right", up: "above", down: "below", higher: "above", lower: "below" };

function parseMove(rest: string): Command | null {
  const tokens = rest.split(" ");
  const hit = findPlacement(tokens);
  if (hit && hit.start > 0) {
    const target = parseRef(tokens.slice(0, hit.start).join(" "));
    if (!target) return null;
    if (!hit.refText) return { type: "nudge", target, dir: hit.dir, amount: 160 };
    const placement = placementFrom(hit);
    return placement?.of ? { type: "move", target, placement } : null;
  }
  const m = rest.match(
    /^(.+?) (?:to the )?(left|right|up|down|higher|lower)(?: (?:by )?(\d+)(?: pixels?| px| points?)?| (a (?:little )?bit|a little|slightly|a lot|way))?$/,
  );
  if (m) {
    const target = parseRef(m[1]);
    if (!target) return null;
    let amount = 160;
    if (m[3]) amount = Number(m[3]);
    else if (m[4]) amount = /lot|way/.test(m[4]) ? 400 : 50;
    return { type: "nudge", target, dir: NUDGE_DIRS[m[2]], amount };
  }
  return null;
}

// ───────────────────────────── style ─────────────────────────────

const STYLE_WORDS = new Set([
  "dashed",
  "dotted",
  "solid",
  "thick",
  "thicker",
  "bold",
  "thin",
  "thinner",
  "transparent",
  "hollow",
  "empty",
  "hatched",
  "hachure",
  "crosshatched",
]);
const STYLE_QUALIFIERS: Record<string, "fill" | "stroke" | "text"> = {
  border: "stroke",
  outline: "stroke",
  stroke: "stroke",
  edge: "stroke",
  lines: "stroke",
  line: "stroke",
  text: "text",
  font: "text",
  label: "text",
  writing: "text",
  fill: "fill",
  background: "fill",
  inside: "fill",
};
const STYLE_FILLER = new Set(["color", "colored", "with", "a", "an", "the", "in", "to", "into", "be", "and", "no", "fill", "s"]);

function styleFromWords(words: string[]): StylePatch {
  const style: StylePatch = {};
  let target: "fill" | "stroke" | "text" | "auto" = "auto";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w in STYLE_QUALIFIERS) {
      // "no fill"
      if (w === "fill" && words[i - 1] === "no") style.noFill = true;
      else target = STYLE_QUALIFIERS[w];
    }
  }
  for (const w of words) {
    if (w in COLOR_WORDS) style.color = { name: COLOR_WORDS[w], target };
    else if (w === "dashed" || w === "dotted" || w === "solid") style.strokeStyle = w;
    else if (w === "thick" || w === "thicker" || w === "bold") style.strokeWidth = "thick";
    else if (w === "thin" || w === "thinner") style.strokeWidth = "thin";
    else if (w === "transparent" || w === "hollow" || w === "empty") style.noFill = true;
    else if (w === "hatched" || w === "hachure") style.fillStyle = "hachure";
    else if (w === "crosshatched") style.fillStyle = "cross-hatch";
  }
  return style;
}

/** Splits "X red border" into ["X", style] by eating style words from the end. */
function splitStyleTail(part: string): { refText: string; style: StylePatch } | null {
  const tokens = part.split(" ");
  let i = tokens.length;
  while (i > 0) {
    const t = tokens[i - 1];
    if (t in COLOR_WORDS || STYLE_WORDS.has(t) || t in STYLE_QUALIFIERS || STYLE_FILLER.has(t)) i--;
    else break;
  }
  const tail = tokens.slice(i);
  if (!tail.some((t) => t in COLOR_WORDS || STYLE_WORDS.has(t) || (t === "fill" && tail.includes("no")))) return null;
  // Don't let the colour inside "the red box" be eaten when it's the whole ref
  return { refText: tokens.slice(0, i).join(" "), style: styleFromWords(tail) };
}

function parseStyle(verb: string, rest: string): Command[] | null {
  let body = rest;
  // "make the border of box 3 red" -> "box 3 red border"
  const of = body.match(/^(?:the )?(border|outline|stroke|text|fill|background|font)(?: color)? of (.+?) (\w+)$/);
  if (of) body = `${of[2]} ${of[3]} ${of[1]}`;
  if (verb === "fill") body = body.replace(/ with /, " ");
  body = body.replace(/ (?:to|into) (?=(?:\w+ )*?(?:red|pink|purple|violet|blue|teal|cyan|green|yellow|orange|gray|black|white|dashed|dotted|solid|thick|thin|transparent)\b)/, " ");

  const parts = body.split(/ and |,/).map((p) => p.trim()).filter(Boolean);
  const commands: Command[] = [];
  let pendingRefs: Ref[] = [];
  for (const part of parts) {
    const split = splitStyleTail(part);
    if (!split) {
      const r = parseRef(part);
      if (!r) return null;
      pendingRefs.push(r);
      continue;
    }
    const ref = split.refText ? parseRef(split.refText) : { kind: "pronoun", plural: false } as Ref;
    if (!ref) return null;
    const targets = [...pendingRefs, ref];
    pendingRefs = [];
    commands.push({
      type: "style",
      target: targets.length === 1 ? targets[0] : { kind: "list", items: targets },
      style: split.style,
    });
  }
  if (pendingRefs.length || !commands.length) return null;
  return commands;
}
