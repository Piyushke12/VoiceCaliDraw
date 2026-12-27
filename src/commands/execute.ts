import type { Command, Direction, Ref } from "../nlu/types";
import { containsBox, Draft, SIZES, type Box, type El } from "../scene/draft";

const SIZES_FRAME_W = SIZES.frame.w;
import type { HandleRegistry } from "../scene/handles";
import { align, arrange, autoPlaceConnected, distribute, flip, GAP_X, GAP_Y, placeGroup, tidy, untangle } from "./layout";
import { findPart, noun, resolve, type SceneNode } from "./resolve";

export interface ExecInput {
  elements: readonly El[];
  handles: HandleRegistry;
  selected: string[];
  recent: string[];
  viewCenter: { x: number; y: number };
}

export type SideAction =
  | { type: "undo"; times: number }
  | { type: "redo"; times: number }
  | { type: "zoomToFit" }
  | { type: "help" }
  | { type: "canvas"; background?: string; grid?: boolean; theme?: "light" | "dark" };

export interface ResumeState {
  commands: Command[];
  overrides: Map<Ref, number[]>;
  confirmed: boolean;
}

export interface ClarifyOption {
  handle: number;
  title: string;
}

export type ExecOutcome =
  | {
      status: "done";
      /** null when the scene did not change */
      elements: El[] | null;
      handles: HandleRegistry;
      selection: string[] | null;
      focus: string[];
      recent: string[];
      messages: string[];
      actions: SideAction[];
      /** Icon images the new elements refer to */
      files?: Array<{ id: string; mimeType: string; dataURL: string; created: number }>;
    }
  | { status: "clarify"; question: string; options: ClarifyOption[]; ref: Ref; resume: ResumeState }
  | { status: "confirm"; question: string; resume: ResumeState }
  | { status: "error"; message: string };

class Clarify {
  constructor(
    readonly ref: Ref,
    readonly candidates: SceneNode[],
  ) {}
}
class Fail {
  constructor(readonly message: string) {}
}
class NeedsConfirm {
  constructor(readonly question: string) {}
}


/**
 * Runs all commands of one utterance against a draft. Atomic: either every
 * command succeeds and the result is returned for a single updateScene call,
 * or nothing is applied (error / clarification / confirmation).
 */
export function execute(input: ExecInput, resume: ResumeState): ExecOutcome {
  const handles = input.handles.clone();
  const draft = new Draft(input.elements, handles);
  let selected = [...input.selected];
  const recent = [...input.recent];
  const messages: string[] = [];
  const actions: SideAction[] = [];
  let selectionTouched = false;
  let focus: string[] = [];
  // Shapes created without an explicit position: laid out next to what they get connected to.
  const autoPlace: string[] = [];
  // Shapes that got new arrows this utterance: their diagram is re-laid out if the arrows made a tangle.
  const connected: string[] = [];

  const ctx = () => ({ nodes: draft.nodes(), selected, recent, overrides: resume.overrides });
  const need = (ref: Ref, preferShapes = false): SceneNode[] => {
    const r = resolve(ref, { ...ctx(), preferShapes });
    if (r.status === "ok") return r.nodes;
    if (r.status === "ambiguous") throw new Clarify(ref, r.candidates);
    throw new Fail(r.message);
  };
  const needOne = (ref: Ref): SceneNode => need(ref)[0];
  const touch = (ids: string[]) => {
    focus = ids;
    selected = ids.filter((id) => !draft.get(id)?.isDeleted);
    selectionTouched = true;
    for (const id of ids) {
      const i = recent.indexOf(id);
      if (i >= 0) recent.splice(i, 1);
      recent.push(id);
    }
    if (recent.length > 20) recent.splice(0, recent.length - 20);
  };
  const name = (id: string) => {
    const n = draft.nodes().find((x) => x.id === id);
    if (!n) return "it";
    if (n.handle !== undefined) return n.label ? `${n.handle} “${n.label}”` : `${noun(n.kind)} ${n.handle}`;
    return n.label ? `“${n.label}”` : noun(n.kind);
  };

  try {
    for (const cmd of resume.commands) {
      switch (cmd.type) {
        case "undo":
        case "redo":
          actions.push({ type: cmd.type, times: cmd.times });
          messages.push(cmd.type === "undo" ? "Undone" : "Redone");
          break;
        case "zoomToFit":
          actions.push({ type: "zoomToFit" });
          messages.push("Zoomed to fit");
          break;
        case "help":
          actions.push({ type: "help" });
          messages.push("Showing commands");
          break;

        case "create": {
          const anchor = cmd.placement?.of ? needOne(cmd.placement.of) : anchorFor(draft, selected, recent);
          if (cmd.shape === "frame") {
            const ids: string[] = [];
            for (let i = 0; i < cmd.count; i++) {
              const at = { x: input.viewCenter.x + i * (SIZES_FRAME_W + GAP_X), y: input.viewCenter.y };
              ids.push(draft.frameAround([], cmd.labels[i], at));
            }
            touch(ids);
            messages.push(`Created ${ids.map(name).join(", ")}`);
            break;
          }
          if (cmd.shape === "arrow" || cmd.shape === "line") {
            // A free arrow/line: from the anchor's side in the given direction, or at the centre of the view
            const dir = (cmd.placement?.dir as Direction | undefined) ?? "right";
            const len = 200;
            const ids: string[] = [];
            for (let i = 0; i < cmd.count; i++) {
              const v = { left: [-1, 0], right: [1, 0], above: [0, -1], below: [0, 1] }[dir];
              const anchorEl = anchor && cmd.placement ? draft.get(anchor.id) : undefined;
              const base: [number, number] = anchorEl
                ? [anchorEl.x + anchorEl.width / 2 + (v[0] * anchorEl.width) / 2 + v[0] * 8, anchorEl.y + anchorEl.height / 2 + (v[1] * anchorEl.height) / 2 + v[1] * 8]
                : [input.viewCenter.x - (v[0] * len) / 2, input.viewCenter.y - (v[1] * len) / 2 + i * 40];
              const end: [number, number] = [base[0] + v[0] * len, base[1] + v[1] * len];
              ids.push(draft.freeLinear(cmd.shape, base, end, cmd.labels[i], anchorEl ? anchorEl.id : undefined));
            }
            if (cmd.style) for (const id of ids) draft.applyStyle(id, cmd.style);
            touch(ids);
            messages.push(`Drew ${ids.length === 1 ? `a${cmd.shape === "arrow" ? "n" : ""} ${cmd.shape}` : `${ids.length} ${cmd.shape}s`}`);
            break;
          }
          if (cmd.placement?.dir === "inside") {
            if (!anchor || anchor.kind === "arrow" || anchor.kind === "text") throw new Fail("Say which box to put them inside.");
            const ids: string[] = [];
            for (let i = 0; i < cmd.count; i++) ids.push(draft.createShape(cmd.shape, cmd.labels[i], cmd.style, true));
            placeInside(draft, anchor.id, ids);
            touch(ids);
            messages.push(`Created ${ids.map(name).join(", ")} inside ${name(anchor.id)}`);
            break;
          }
          const ids: string[] = [];
          let prev: Box | null = null;
          for (let i = 0; i < cmd.count; i++) {
            const id = draft.createShape(cmd.shape, cmd.labels[i], cmd.style);
            const el = draft.get(id)!;
            const size = { w: el.width, h: el.height };
            let pos: { x: number; y: number };
            if (prev) {
              pos = cmd.layout === "column" ? { x: prev.x + prev.w / 2 - size.w / 2, y: prev.y + prev.h + GAP_Y } : { x: prev.x + prev.w + GAP_X, y: prev.y + prev.h / 2 - size.h / 2 };
            } else {
              pos = placeRelative(size, anchor, (cmd.placement?.dir as Direction | undefined) ?? (anchor ? "right" : undefined), input.viewCenter);
            }
            const exclude = new Set([id, draft.boundText(id)?.id ?? ""]);
            pos = avoidOverlap({ ...pos, ...size }, draft.boxes(exclude), (cmd.placement?.dir as Direction | undefined) ?? (cmd.layout === "column" && prev ? "below" : "right"));
            draft.moveTo(id, pos.x, pos.y);
            prev = { ...pos, ...size };
            ids.push(id);
          }
          // "add X right of Y": pick a spot beside Y that keeps the arrow path clear
          // (skipped when the requested row/column shape doesn't match a side stack).
          const dir = cmd.placement?.dir as Direction | undefined;
          if (dir && anchor && anchor.kind !== "arrow") {
            const sideStack = dir === "left" || dir === "right" ? "column" : "row";
            if (ids.length === 1 || cmd.layout === sideStack) placeGroup(draft, ids, anchor.id, dir);
          }
          touch(ids);
          if (!cmd.placement) autoPlace.push(...ids);
          messages.push(`Created ${ids.map(name).join(", ")}`);
          break;
        }

        case "connect": {
          const groups = cmd.chain.map((r) => need(r).filter((n) => n.kind !== "arrow"));
          let pairs: Array<[string, string]> = [];
          if (groups.length === 1) {
            // “connect them”: link in reading order (left→right, then top→bottom)
            const g = [...groups[0]].sort((a, b) => (Math.abs(a.x - b.x) > 40 ? a.x - b.x : a.y - b.y));
            if (g.length < 2) throw new Fail("I need two shapes to connect. Try “connect 1 to 2”.");
            for (let i = 0; i + 1 < g.length; i++) pairs.push([g[i].id, g[i + 1].id]);
          } else {
            for (let i = 0; i + 1 < groups.length; i++) for (const a of groups[i]) for (const b of groups[i + 1]) pairs.push([a.id, b.id]);
          }
          pairs = pairs.filter(([a, b]) => a !== b);
          if (cmd.bothWays) pairs = [...pairs, ...pairs.map(([a, b]) => [b, a] as [string, string])];
          const made: string[] = [];
          const updated: string[] = [];
          const newPairs: Array<[string, string]> = [];
          for (const [a, b] of pairs) {
            const existing = draft.arrowBetween(a, b);
            if (existing) {
              // Already connected: "connect X to Y labelled Z" means label / restyle that arrow.
              if (cmd.label) draft.relabel(existing.id, cmd.label);
              if (cmd.style) draft.applyStyle(existing.id, cmd.style);
              if (cmd.label || cmd.style) updated.push(existing.id);
              continue;
            }
            const id = draft.connect(a, b, cmd.label, cmd.style);
            if (id) {
              made.push(id);
              newPairs.push([a, b]);
              connected.push(a, b);
            }
          }
          if (!made.length && !updated.length) throw new Fail(pairs.length ? "Those are already connected." : "I need two different shapes to connect.");
          touch([...made, ...updated]);
          const parts: string[] = [];
          if (newPairs.length) parts.push(`Connected ${newPairs.map(([a, b]) => `${name(a)} → ${name(b)}`).join(", ")}${cmd.label ? ` (“${cmd.label}”)` : ""}`);
          if (updated.length) parts.push(`${cmd.label ? `Labelled ${updated.length === 1 ? "the arrow" : `${updated.length} arrows`} “${cmd.label}”` : `Restyled ${updated.length === 1 ? "the arrow" : `${updated.length} arrows`}`}`);
          messages.push(parts.join(" · "));
          break;
        }

        case "move": {
          const targets = need(cmd.target, true);
          const of = needOne(cmd.placement.of!);
          const moving = new Set(targets.map((t) => t.id));
          if (moving.has(of.id)) throw new Fail("Can't place something relative to itself.");
          if (cmd.placement.dir === "inside") {
            if (of.kind === "arrow" || of.kind === "text") throw new Fail(`${name(of.id)} can't contain other shapes.`);
            const container = draft.get(of.id)!;
            if (targets.some((t) => containsBox(draft.get(t.id)!, container))) throw new Fail("Can't put a box inside something it contains.");
            placeInside(draft, of.id, targets.map((t) => t.id));
            touch([...moving]);
            messages.push(`Moved ${targets.map((t) => name(t.id)).join(", ")} inside ${name(of.id)}`);
            break;
          }
          const dir = cmd.placement.dir;
          // Several shapes moved together stay together: a centred stack beside the anchor.
          placeGroup(draft, targets.map((t) => t.id), of.id, dir);
          touch([...moving]);
          messages.push(`Moved ${targets.map((t) => name(t.id)).join(", ")} ${dirWord(dir)} ${name(of.id)}`);
          break;
        }

        case "nudge": {
          const targets = need(cmd.target, true);
          const [dx, dy] = { left: [-1, 0], right: [1, 0], above: [0, -1], below: [0, 1] }[cmd.dir];
          for (const t of targets) draft.moveBy(t.id, dx * cmd.amount, dy * cmd.amount);
          touch(targets.map((t) => t.id));
          messages.push(`Moved ${targets.map((t) => name(t.id)).join(", ")} ${{ left: "left", right: "right", above: "up", below: "down" }[cmd.dir]}`);
          break;
        }

        case "delete": {
          const targets = need(cmd.target);
          const names = targets.map((t) => name(t.id));
          draft.remove(targets.map((t) => t.id));
          selected = [];
          selectionTouched = true;
          focus = [];
          messages.push(`Deleted ${names.join(", ")}`);
          break;
        }

        case "clear": {
          const all = draft.live().map((e) => e.id);
          if (!all.length) throw new Fail("The canvas is already empty.");
          if (!resume.confirmed) {
            const count = draft.nodes().filter((n) => n.kind !== "arrow").length;
            throw new NeedsConfirm(`Delete everything on the canvas (${count} shape${count === 1 ? "" : "s"})?`);
          }
          draft.remove(all);
          selected = [];
          selectionTouched = true;
          messages.push("Cleared the canvas");
          break;
        }

        case "style": {
          const targets = need(cmd.target, !!cmd.style.color && cmd.style.color.target !== "stroke" || !!cmd.style.noFill || !!cmd.style.fillStyle);
          for (const t of targets) {
            draft.applyStyle(t.id, cmd.style);
            if (cmd.props) draft.setProps(t.id, cmd.props);
          }
          touch(targets.map((t) => t.id));
          messages.push(`Styled ${targets.map((t) => name(t.id)).join(", ")}`);
          break;
        }

        case "changeType": {
          const targets = need(cmd.target, true).filter((t) => ["rectangle", "ellipse", "diamond"].includes(t.kind));
          if (!targets.length) throw new Fail("Only boxes, circles and diamonds can change shape.");
          for (const t of targets) draft.changeType(t.id, cmd.shape);
          touch(targets.map((t) => t.id));
          messages.push(`Changed ${targets.map((t) => name(t.id)).join(", ")} to ${noun(cmd.shape)}${targets.length > 1 ? "es" : ""}`);
          break;
        }

        case "duplicate": {
          const targets = need(cmd.target, true).filter((t) => t.kind !== "arrow");
          if (!targets.length) throw new Fail("Nothing to duplicate.");
          const copies: string[] = [];
          for (let i = 0; i < Math.max(1, cmd.count); i++) {
            const made = draft.duplicate(targets.map((t) => t.id), 0, 0);
            // Put each copy next to its original, keeping arrows and other shapes clear
            made.forEach((id, k) => placeGroup(draft, [id], i === 0 ? targets[k].id : copies[copies.length - targets.length + k], "right"));
            copies.push(...made);
          }
          touch(copies);
          messages.push(`Duplicated ${targets.map((t) => name(t.id)).join(", ")}${cmd.count > 1 ? ` ×${cmd.count}` : ""}`);
          break;
        }

        case "group":
        case "ungroup": {
          const targets = need(cmd.target, true);
          if (cmd.type === "group") {
            draft.group(targets.map((t) => t.id));
            messages.push(`Grouped ${targets.map((t) => name(t.id)).join(", ")}`);
          } else {
            if (!draft.ungroup(targets.map((t) => t.id))) throw new Fail("That isn't in a group.");
            messages.push(`Ungrouped ${targets.map((t) => name(t.id)).join(", ")}`);
          }
          touch(targets.map((t) => t.id));
          break;
        }

        case "lock": {
          const targets = need(cmd.target, true);
          draft.setLocked(targets.map((t) => t.id), cmd.locked);
          touch(targets.map((t) => t.id));
          messages.push(`${cmd.locked ? "Locked" : "Unlocked"} ${targets.map((t) => name(t.id)).join(", ")}`);
          break;
        }

        case "layer": {
          const targets = need(cmd.target, true);
          draft.reorder(targets.map((t) => t.id), cmd.to);
          touch(targets.map((t) => t.id));
          const words = { front: "Brought to front", back: "Sent to back", forward: "Brought forward", backward: "Sent backward" };
          messages.push(`${words[cmd.to]}: ${targets.map((t) => name(t.id)).join(", ")}`);
          break;
        }

        case "align":
        case "distribute":
        case "flip": {
          const targets = need(cmd.target, true).filter((t) => t.kind !== "arrow");
          const min = cmd.type === "distribute" ? 3 : cmd.type === "align" ? 2 : 1;
          if (targets.length < min) throw new Fail(`Name at least ${min} shapes to ${cmd.type}.`);
          const ids = targets.map((t) => t.id);
          if (cmd.type === "align") align(draft, ids, cmd.edge);
          else if (cmd.type === "distribute") distribute(draft, ids, cmd.axis);
          else flip(draft, ids, cmd.axis);
          touch(ids);
          const detail = cmd.type === "align" ? cmd.edge : cmd.axis;
          messages.push(`${cmd.type === "align" ? "Aligned" : cmd.type === "distribute" ? "Distributed" : "Flipped"} ${targets.map((t) => name(t.id)).join(", ")} (${detail})`);
          break;
        }

        case "frame": {
          const targets = cmd.target ? need(cmd.target, true).filter((t) => t.kind !== "arrow") : [];
          const id = draft.frameAround(targets.map((t) => t.id), cmd.name, input.viewCenter);
          touch([id]);
          messages.push(`Framed ${targets.length ? targets.map((t) => name(t.id)).join(", ") : "an empty area"}${cmd.name ? ` as “${cmd.name}”` : ""}`);
          break;
        }

        case "canvas": {
          actions.push({ type: "canvas", background: cmd.background, grid: cmd.grid, theme: cmd.theme });
          const bits = [cmd.background && `background ${cmd.background}`, cmd.grid !== undefined && `grid ${cmd.grid ? "on" : "off"}`, cmd.theme && `${cmd.theme} mode`].filter(Boolean);
          messages.push(`Canvas: ${bits.join(", ")}`);
          break;
        }

        case "relabel": {
          const t = needOne(cmd.target);
          // "replace X with Y" changes just that part of the label (when X is in it); otherwise the whole label becomes the text
          const current = cmd.find ? draft.labelOf(t.id) : undefined;
          const hit = current && cmd.find ? findPart(current, cmd.find) : null;
          draft.relabel(t.id, hit && current ? current.slice(0, hit.start) + cmd.text + current.slice(hit.end) : cmd.text);
          touch([t.id]);
          messages.push(`Labelled ${name(t.id)}`);
          break;
        }

        case "resize": {
          const targets = need(cmd.target, true);
          for (const t of targets) draft.resize(t.id, cmd.factor);
          touch(targets.map((t) => t.id));
          messages.push(`${cmd.factor > 1 ? "Enlarged" : "Shrank"} ${targets.map((t) => name(t.id)).join(", ")}`);
          break;
        }

        case "select": {
          const targets = need(cmd.target);
          touch(targets.map((t) => t.id));
          messages.push(`Selected ${targets.length === 1 ? name(targets[0].id) : `${targets.length} items`}`);
          break;
        }

        case "arrange": {
          const targets = need(cmd.target, true).filter((t) => t.kind !== "arrow");
          if (targets.length < 2) throw new Fail("Name at least two shapes to arrange.");
          arrange(draft, targets.map((t) => t.id), cmd.layout);
          touch(targets.map((t) => t.id));
          messages.push(`Arranged ${targets.map((t) => name(t.id)).join(", ")} ${cmd.layout === "column" ? "in a column" : "in a row"}`);
          break;
        }

        case "splice": {
          const via = (from: string, to: string, make: string) => {
            const gone = draft.arrowBetween(from, to);
            if (gone) draft.remove([gone.id]);
            draft.connect(from, make, undefined, undefined);
            draft.connect(make, to, undefined, undefined);
          };
          let created: string;
          if (cmd.mode === "between") {
            const a = needOne(cmd.a);
            const b = needOne(cmd.b);
            if (a.id === b.id || a.kind === "arrow" || b.kind === "arrow") throw new Fail("Say two different boxes to put it between.");
            // The flow may run either way; follow the arrow that exists, else a to b.
            const [from, to] = !draft.arrowBetween(a.id, b.id) && draft.arrowBetween(b.id, a.id) ? [b, a] : [a, b];
            created = draft.createShape("rectangle", cmd.label, undefined);
            const ea = draft.get(from.id)!;
            const eb = draft.get(to.id)!;
            const el = draft.get(created)!;
            const size = { w: el.width, h: el.height };
            const cx = (ea.x + ea.width / 2 + eb.x + eb.width / 2) / 2;
            const cy = (ea.y + ea.height / 2 + eb.y + eb.height / 2) / 2;
            const horizontal = Math.abs(eb.x - ea.x) >= Math.abs(eb.y - ea.y);
            const pos = avoidOverlap({ x: cx - size.w / 2, y: cy - size.h / 2, ...size }, draft.boxes(new Set([created, draft.boundText(created)?.id ?? ""])), horizontal ? "below" : "right");
            draft.moveTo(created, pos.x, pos.y);
            via(from.id, to.id, created);
            messages.push(`Added “${cmd.label}” between ${name(from.id)} and ${name(to.id)}`);
          } else {
            const of = needOne(cmd.of);
            if (of.kind === "arrow") throw new Fail("Say which box it goes next to.");
            const incoming = cmd.mode === "before";
            created = draft.createShape("rectangle", cmd.label, undefined);
            // the neighbours on that side (boxes joined to it by an arrow)
            const neighbours = draft.arrowsOf(of.id).flatMap((ar) => {
              const s = (ar as { startBinding?: { elementId: string } }).startBinding?.elementId;
              const en = (ar as { endBinding?: { elementId: string } }).endBinding?.elementId;
              return incoming ? (en === of.id && s ? [s] : []) : s === of.id && en ? [en] : [];
            });
            if (neighbours.length) {
              for (const n of neighbours) {
                const gone = incoming ? draft.arrowBetween(n, of.id) : draft.arrowBetween(of.id, n);
                if (gone) draft.remove([gone.id]);
                if (incoming) draft.connect(n, created, undefined, undefined);
                else draft.connect(created, n, undefined, undefined);
              }
              if (incoming) draft.connect(created, of.id, undefined, undefined);
              else draft.connect(of.id, created, undefined, undefined);
              const near = draft.get(neighbours[0])!;
              const target = draft.get(of.id)!;
              const el = draft.get(created)!;
              const size = { w: el.width, h: el.height };
              const pos = avoidOverlap(
                { x: (near.x + near.width / 2 + target.x + target.width / 2) / 2 - size.w / 2, y: (near.y + near.height / 2 + target.y + target.height / 2) / 2 - size.h / 2, ...size },
                draft.boxes(new Set([created, draft.boundText(created)?.id ?? ""])),
                Math.abs(target.x - near.x) >= Math.abs(target.y - near.y) ? "below" : "right",
              );
              draft.moveTo(created, pos.x, pos.y);
            } else {
              // nothing connected on that side yet: put it beside and join them
              placeGroup(draft, [created], of.id, incoming ? "left" : "right");
              if (incoming) draft.connect(created, of.id, undefined, undefined);
              else draft.connect(of.id, created, undefined, undefined);
            }
            messages.push(`Added “${cmd.label}” ${incoming ? "before" : "after"} ${name(of.id)}`);
          }
          touch([created]);
          break;
        }

        case "strays": {
          // Arrows with a loose end: not attached to a shape at one or both ends.
          const strays = draft.live().filter((e) => e.type === "arrow" && (!(e as { startBinding?: unknown }).startBinding || !(e as { endBinding?: unknown }).endBinding));
          if (!strays.length) throw new Fail("There are no stray arrows (every arrow is attached at both ends). Tell me which one to remove.");
          draft.remove(strays.map((e) => e.id));
          selected = [];
          selectionTouched = true;
          focus = [];
          messages.push(`Removed ${strays.length} stray arrow${strays.length === 1 ? "" : "s"} (loose end)`);
          break;
        }

        case "tidy": {
          const n = tidy(draft);
          actions.push({ type: "zoomToFit" });
          messages.push(n > 1 ? `Tidied the layout (${n} shapes)` : "Nothing to tidy");
          break;
        }

        case "deselect":
          selected = [];
          selectionTouched = true;
          messages.push("Selection cleared");
          break;
      }
    }
    // Shapes created this utterance without a position go beside what they're connected to.
    if (autoPlace.length) autoPlaceConnected(draft, autoPlace);
    // New arrows may have made a tangle (an arrow through a shape, crossings): tidy just that diagram.
    if (connected.length && untangle(draft, connected)) messages.push("Re-arranged the connected shapes so the arrows don't cross them");
  } catch (e) {
    if (e instanceof Clarify) {
      const options = e.candidates
        .filter((c) => c.handle !== undefined)
        .slice(0, 6)
        .map((c) => ({ handle: c.handle!, title: c.label || `${noun(c.kind)} ${c.handle}` }));
      if (!options.length) return { status: "error", message: "That matches several things. Try using a number." };
      return {
        status: "clarify",
        question: `Which one? ${options.length} match.`,
        options,
        ref: e.ref,
        resume,
      };
    }
    if (e instanceof NeedsConfirm) return { status: "confirm", question: e.question, resume };
    if (e instanceof Fail) return { status: "error", message: e.message };
    throw e;
  }

  return {
    status: "done",
    elements: draft.changed.size ? draft.elements() : null,
    handles,
    selection: selectionTouched ? selected : null,
    focus,
    recent,
    messages,
    actions,
    ...(draft.files.size ? { files: [...draft.files.values()] } : {}),
  };
}

// ───────────────────────── layout ─────────────────────────

function anchorFor(draft: Draft, selected: string[], recent: string[]): SceneNode | null {
  const nodes = draft.nodes().filter((n) => n.kind !== "arrow");
  const sel = nodes.filter((n) => selected.includes(n.id));
  if (sel.length === 1) return sel[0];
  for (let i = recent.length - 1; i >= 0; i--) {
    const n = nodes.find((x) => x.id === recent[i]);
    if (n) return n;
  }
  return null;
}

function placeRelative(
  size: { w: number; h: number },
  anchor: { x: number; y: number; w: number; h: number } | null,
  dir: Direction | undefined,
  viewCenter: { x: number; y: number },
): { x: number; y: number } {
  if (!anchor || !dir) return { x: Math.round(viewCenter.x - size.w / 2), y: Math.round(viewCenter.y - size.h / 2) };
  const acx = anchor.x + anchor.w / 2;
  const acy = anchor.y + anchor.h / 2;
  switch (dir) {
    case "right":
      return { x: anchor.x + anchor.w + GAP_X, y: acy - size.h / 2 };
    case "left":
      return { x: anchor.x - GAP_X - size.w, y: acy - size.h / 2 };
    case "above":
      return { x: acx - size.w / 2, y: anchor.y - GAP_Y - size.h };
    case "below":
      return { x: acx - size.w / 2, y: anchor.y + anchor.h + GAP_Y };
  }
}

const overlaps = (a: Box, b: Box, m = 24) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;

/** Slides a box perpendicular to its placement direction until it no longer overlaps anything. */
function avoidOverlap(box: Box, others: Box[], dir: Direction): { x: number; y: number } {
  const b = { ...box };
  for (let i = 0; i < 30 && others.some((o) => overlaps(b, o)); i++) {
    if (dir === "left" || dir === "right") b.y += b.h + GAP_Y / 2;
    else b.x += b.w + GAP_X / 2;
  }
  return { x: Math.round(b.x), y: Math.round(b.y) };
}

const dirWord = (d: Direction) => ({ left: "left of", right: "right of", above: "above", below: "below" })[d];


/**
 * Stacks `childIds` (after any existing direct children) in a centred column
 * inside the container, moves the container's label to the top, and grows the
 * container to fit. Ellipses and diamonds get extra room for their curved edges.
 */
function placeInside(draft: Draft, containerId: string, childIds: string[]) {
  const pad = 20;
  const gap = 18;
  draft.demoteIcon(containerId);
  draft.labelToTop(containerId);
  const label = draft.boundText(containerId);
  const header = label ? label.height + 16 : pad;

  const moving = new Set(childIds);
  const existing = draft.childrenOf(containerId).filter((e) => !moving.has(e.id));
  const direct = existing.filter((e) => !existing.some((o) => o.id !== e.id && containsBox(o, e))).sort((a, b) => a.y - b.y);
  const stack: El[] = [...direct, ...childIds.map((id) => draft.get(id)!).filter(Boolean)];
  if (!stack.length) return;

  const maxW = Math.max(...stack.map((e) => e.width));
  const totalH = stack.reduce((sum, e) => sum + e.height, 0) + gap * (stack.length - 1);
  const container = draft.get(containerId)!;
  const curve = container.type === "rectangle" || container.type === "frame" ? 1 : 1.45;
  draft.growTo(containerId, (maxW + pad * 2) * curve, (header + totalH + pad) * curve);

  const c = draft.get(containerId)!;
  const innerTop = c.y + header + (c.height - (header + totalH + pad)) * (curve > 1 ? 0.3 : 0);
  let y = innerTop;
  for (const e of stack) {
    const cur = draft.get(e.id)!;
    draft.moveTo(e.id, Math.round(c.x + (c.width - cur.width) / 2), Math.round(y));
    y += cur.height + gap;
  }
}
