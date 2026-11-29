import { describe, expect, it } from "vitest";
import type { SceneNode } from "../commands/resolve";
import { toCommands, toRef } from "./client";
import { summarizeNodes } from "./summarize";

describe("toRef", () => {
  it("maps numbers, pronouns and labels", () => {
    expect(toRef("#3")).toEqual({ kind: "handle", n: 3 });
    expect(toRef("12")).toEqual({ kind: "handle", n: 12 });
    expect(toRef("it")).toEqual({ kind: "pronoun", plural: false });
    expect(toRef("them")).toEqual({ kind: "pronoun", plural: true });
    expect(toRef("all:arrow")).toEqual({ kind: "all", shape: "arrow" });
    expect(toRef("Client")).toEqual({ kind: "desc", label: "Client" });
    expect(toRef("  ")).toBeNull();
    expect(toRef("arrow #27 -> #24")).toEqual({ kind: "between", from: { kind: "handle", n: 27 }, to: { kind: "handle", n: 24 } });
    expect(toRef("#3->#4")).toEqual({ kind: "between", from: { kind: "handle", n: 3 }, to: { kind: "handle", n: 4 } });
  });
});

describe("toCommands", () => {
  it("narration: create two boxes, then connect both to the server", () => {
    expect(
      toCommands([
        { action: "create", shape: "rectangle", labels: ["client", "Gateway"] },
        { action: "connect", from: ["Client", "Gateway"], to: ["#1"] },
      ]),
    ).toEqual([
      { type: "create", shape: "rectangle", count: 2, labels: ["Client", "Gateway"], style: undefined, placement: undefined, layout: "row" },
      {
        type: "connect",
        chain: [
          { kind: "list", items: [{ kind: "desc", label: "Client" }, { kind: "desc", label: "Gateway" }] },
          { kind: "handle", n: 1 },
        ],
        label: undefined,
        style: undefined,
      },
    ]);
  });

  it("style, move, nudge, relabel, resize, history", () => {
    expect(
      toCommands([
        { action: "style", targets: ["#2"], color: "red", color_part: "stroke" },
        { action: "move", targets: ["#3"], position: "below", relative_to: "#1" },
        { action: "move", targets: ["it"], position: "left" },
        { action: "relabel", targets: ["#4"], text: "home" },
        { action: "resize", targets: ["#4"], factor: 99 },
        { action: "undo", times: 2 },
      ]),
    ).toEqual([
      { type: "style", target: { kind: "handle", n: 2 }, style: { color: { name: "red", target: "stroke" } } },
      { type: "move", target: { kind: "handle", n: 3 }, placement: { dir: "below", of: { kind: "handle", n: 1 } } },
      { type: "nudge", target: { kind: "pronoun", plural: false }, dir: "left", amount: 160 },
      { type: "relabel", target: { kind: "handle", n: 4 }, text: "Home" },
      { type: "resize", target: { kind: "handle", n: 4 }, factor: 99 }, // no cap
      { type: "undo", times: 2 },
    ]);
  });

  it("drops invalid entries instead of guessing", () => {
    expect(
      toCommands([
        { action: "delete" },
        { action: "style", targets: ["#1"] },
        { action: "connect", from: ["#1"] },
        // @ts-expect-error unknown action from a misbehaving model
        { action: "explode", targets: ["#1"] },
      ]),
    ).toEqual([]);
  });
});

describe("summarizeNodes", () => {
  const base = { stroke: "#1e1e1e", fill: "transparent", label: "", order: 0 };
  it("formats shapes with geometry, containment, arrows and selection", () => {
    const nodes: SceneNode[] = [
      { ...base, id: "c", kind: "rectangle", handle: 7, label: "Client", x: 100, y: 80, w: 220, h: 160 },
      { ...base, id: "k", kind: "rectangle", handle: 13, label: "Private Key", x: 140.4, y: 130, w: 140, h: 44, inside: "c" },
      { ...base, id: "s", kind: "rectangle", handle: 10, label: "Server", x: 420, y: 200, w: 180, h: 80 },
      { ...base, id: "d", kind: "ellipse", handle: 11, label: "DB", fill: "#a5d8ff", x: 700, y: 200, w: 170, h: 90 },
      { ...base, id: "a1", kind: "arrow", x: 0, y: 0, w: 1, h: 1, start: "c", end: "s" },
      { ...base, id: "a2", kind: "arrow", label: "HTTPS", x: 0, y: 0, w: 1, h: 1, start: "s", end: "d" },
      { ...base, id: "a3", kind: "arrow", x: 0, y: 0, w: 1, h: 1 },
    ];
    const lines = summarizeNodes(nodes, ["k"]).map((l) => l.replace(/ +/g, " "));
    expect(lines).toEqual([
      "#7 rectangle \"Client\" x=100 y=80 w=220 h=160",
      "#13 rectangle \"Private Key\" x=140 y=130 w=140 h=44 inside #7",
      "#10 rectangle \"Server\" x=420 y=200 w=180 h=80",
      "#11 ellipse \"DB\" x=700 y=200 w=170 h=90 fill=blue",
      "arrow #7 -> #10",
      "arrow #10 -> #11 label \"HTTPS\"",
      "selected: #13",
    ]);
  });
  it("empty canvas", () => {
    expect(summarizeNodes([], [])).toEqual(["selected: none"]);
  });
});
