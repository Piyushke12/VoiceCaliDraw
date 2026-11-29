import { describe, expect, it } from "vitest";
import { normalize } from "./normalize";
import { parse, splitClauses } from "./parse";
import type { Command } from "./types";

const cmds = (s: string): Command[] => {
  const r = parse(s);
  if (!r.ok) throw new Error(`failed to parse “${s}”: ${r.reason}`);
  return r.commands;
};
const one = (s: string): Command => {
  const c = cmds(s);
  expect(c).toHaveLength(1);
  return c[0];
};

describe("normalize", () => {
  it("lowercases, strips fillers and converts number words", () => {
    expect(normalize("Please, can you add THREE boxes?")).toBe("add 3 boxes");
    expect(normalize("Move box two to the left of number for.")).toBe("move box 2 to the left of number 4");
  });
  it("keeps 'one' as a noun after adjectives", () => {
    expect(normalize("make the red one blue")).toBe("make the red one blue");
    expect(normalize("add one circle")).toBe("add 1 circle");
  });
  it("normalizes British spelling", () => {
    expect(normalize("Colour it grey")).toBe("color it gray");
  });
});

describe("clause splitting", () => {
  it("splits on 'and' only before a verb", () => {
    expect(splitClauses("add a box called terms and conditions")).toEqual(["add a box called terms and conditions"]);
    expect(splitClauses("add a box called login and connect them")).toEqual(["add a box called login", "connect them"]);
  });
  it("always splits on 'then' and inherits the verb", () => {
    expect(splitClauses("delete 2 then 3")).toEqual(["delete 2", "delete 3"]);
  });
});

describe("create", () => {
  it("basic shapes", () => {
    expect(one("add a box")).toMatchObject({ type: "create", shape: "rectangle", count: 1, labels: [] });
    expect(one("draw a circle")).toMatchObject({ type: "create", shape: "ellipse" });
    expect(one("create a diamond")).toMatchObject({ type: "create", shape: "diamond" });
  });
  it("labels, colours and placement", () => {
    expect(one("add a blue box called login to the right")).toMatchObject({
      type: "create",
      shape: "rectangle",
      labels: ["Login"],
      style: { color: { name: "blue" } },
      placement: { dir: "right" },
    });
    expect(one("add a yellow diamond valid below box 2")).toMatchObject({
      shape: "diamond",
      labels: ["Valid"],
      placement: { dir: "below", of: { kind: "handle", n: 2 } },
    });
    expect(one("add a green box called payment below login")).toMatchObject({
      labels: ["Payment"],
      placement: { dir: "below", of: { kind: "desc", label: "login" } },
    });
  });
  it("label before the shape word", () => {
    expect(one("add a login box")).toMatchObject({ shape: "rectangle", labels: ["Login"] });
  });
  it("counts and label lists", () => {
    expect(one("draw three circles in a row")).toMatchObject({ shape: "ellipse", count: 3, layout: "row" });
    expect(one("add three boxes called a, b and c")).toMatchObject({ count: 3, labels: ["A", "B", "C"] });
    expect(one("add boxes called start and end in a column")).toMatchObject({ count: 2, labels: ["Start", "End"], layout: "column" });
  });
  it("keeps 'and' inside a single label", () => {
    expect(one("add a box called terms and conditions")).toMatchObject({ count: 1, labels: ["Terms and conditions"] });
  });
  it("text", () => {
    expect(one("write hello world")).toMatchObject({ shape: "text", labels: ["Hello world"] });
    expect(one("add a note saying remember the milk")).toMatchObject({ shape: "text", labels: ["Remember the milk"] });
    expect(one("add text welcome")).toMatchObject({ shape: "text", labels: ["Welcome"] });
  });
  it("treats 'right' at the start of a command as 'write'", () => {
    expect(one("Right hello world")).toMatchObject({ type: "create", shape: "text", labels: ["Hello world"] });
    expect(one("rite welcome")).toMatchObject({ type: "create", shape: "text", labels: ["Welcome"] });
    expect(one("right sign in in box 2")).toMatchObject({ type: "relabel", target: { n: 2 }, text: "Sign in" });
    expect(cmds("add a box and right hello")).toMatchObject([{ type: "create", shape: "rectangle" }, { type: "create", shape: "text", labels: ["Hello"] }]);
    // "right" as a direction is untouched
    expect(one("move it right")).toMatchObject({ type: "nudge", dir: "right" });
    expect(one("add a box to the right")).toMatchObject({ type: "create", placement: { dir: "right" } });
  });
  it("make/put with an article creates", () => {
    expect(one("make a red circle")).toMatchObject({ type: "create", shape: "ellipse", style: { color: { name: "red" } } });
    expect(one("put a box next to login")).toMatchObject({ type: "create", placement: { dir: "right" } });
  });
  it("bare label with add", () => {
    expect(one("add checkout")).toMatchObject({ type: "create", shape: "rectangle", labels: ["Checkout"] });
  });
});

describe("connect", () => {
  it("chains and pronouns", () => {
    expect(one("connect login to dashboard")).toMatchObject({
      type: "connect",
      chain: [
        { kind: "desc", label: "login" },
        { kind: "desc", label: "dashboard" },
      ],
    });
    expect(one("connect 1 to 2 to 3")).toMatchObject({ chain: [{ n: 1 }, { n: 2 }, { n: 3 }] });
    expect(one("connect them")).toMatchObject({ chain: [{ kind: "pronoun", plural: true }] });
    expect(one("link box 2 and box 3")).toMatchObject({ chain: [{ n: 2 }, { n: 3 }] });
  });
  it("arrow phrasing with label and style", () => {
    expect(one("draw a dashed arrow from 4 to 5 labeled retry")).toMatchObject({
      type: "connect",
      chain: [{ n: 4 }, { n: 5 }],
      label: "Retry",
      style: { strokeStyle: "dashed" },
    });
    expect(one("add an arrow between login and error")).toMatchObject({ chain: [{ label: "login" }, { label: "error" }] });
  });
  it("both ways", () => {
    expect(one("connect client and server both ways")).toMatchObject({ type: "connect", bothWays: true, chain: [{ label: "client" }, { label: "server" }] });
    expect(one("connect 1 to 2")).not.toHaveProperty("bothWays");
  });
  it("'back to' and a follow-up label clause", () => {
    expect(cmds("connect error back to login and label it retry")).toMatchObject([
      { type: "connect", chain: [{ label: "error" }, { label: "login" }] },
      { type: "relabel", target: { kind: "pronoun" }, text: "Retry" },
    ]);
  });
});

describe("move", () => {
  it("relative placement", () => {
    expect(one("move it to the right of error")).toMatchObject({
      type: "move",
      target: { kind: "pronoun" },
      placement: { dir: "right", of: { label: "error" } },
    });
    expect(one("move box 3 below login")).toMatchObject({ type: "move", target: { n: 3 }, placement: { dir: "below" } });
    expect(one("put it above the diamond")).toMatchObject({ type: "move", placement: { dir: "above", of: { shape: "diamond" } } });
  });
  it("nudges", () => {
    expect(one("move box 3 down a bit")).toMatchObject({ type: "nudge", target: { n: 3 }, dir: "below", amount: 50 });
    expect(one("move it left by 200")).toMatchObject({ type: "nudge", dir: "left", amount: 200 });
    expect(one("move it to the right")).toMatchObject({ type: "nudge", dir: "right" });
  });
});

describe("style", () => {
  it("single target", () => {
    expect(one("make error red")).toMatchObject({ type: "style", target: { label: "error" }, style: { color: { name: "red", target: "auto" } } });
    expect(one("make it dashed")).toMatchObject({ type: "style", target: { kind: "pronoun" }, style: { strokeStyle: "dashed" } });
    expect(one("color box 2 blue")).toMatchObject({ type: "style", target: { n: 2 }, style: { color: { name: "blue" } } });
    expect(one("make the red box green")).toMatchObject({ target: { kind: "desc", shape: "rectangle", color: "red" }, style: { color: { name: "green" } } });
  });
  it("qualifiers", () => {
    expect(one("make the border of box 3 red")).toMatchObject({ target: { n: 3 }, style: { color: { name: "red", target: "stroke" } } });
    expect(one("make box 3 red border")).toMatchObject({ style: { color: { target: "stroke" } } });
    expect(one("make all arrows thick")).toMatchObject({ target: { kind: "all", shape: "arrow" }, style: { strokeWidth: "thick" } });
  });
  it("several targets", () => {
    expect(cmds("make dashboard green and error red")).toMatchObject([
      { type: "style", target: { label: "dashboard" }, style: { color: { name: "green" } } },
      { type: "style", target: { label: "error" }, style: { color: { name: "red" } } },
    ]);
    expect(one("make 2 and 3 green")).toMatchObject({ target: { kind: "list", items: [{ n: 2 }, { n: 3 }] } });
  });
  it("change/set/turn", () => {
    expect(one("change box 4 to orange")).toMatchObject({ type: "style", target: { n: 4 }, style: { color: { name: "orange" } } });
    expect(one("turn it purple")).toMatchObject({ type: "style", style: { color: { name: "purple" } } });
  });
});

describe("relabel / resize / delete / misc", () => {
  it("relabel", () => {
    expect(one("rename box 4 to home")).toMatchObject({ type: "relabel", target: { n: 4 }, text: "Home" });
    expect(one("label it retry")).toMatchObject({ type: "relabel", target: { kind: "pronoun" }, text: "Retry" });
    expect(one("change the text of login to sign in")).toMatchObject({ type: "relabel", target: { label: "login" }, text: "Sign in" });
    expect(one("change login to sign in")).toMatchObject({ type: "relabel", text: "Sign in" });
    expect(one("call the red box payment")).toMatchObject({ type: "relabel", target: { color: "red", shape: "rectangle" }, text: "Payment" });
  });
  it("resize", () => {
    expect(one("make the diamond bigger")).toMatchObject({ type: "resize", target: { shape: "diamond" }, factor: 1.4 });
    expect(one("make it twice as big")).toMatchObject({ type: "resize", factor: 2 });
    expect(one("shrink box 2")).toMatchObject({ type: "resize", target: { n: 2 }, factor: 0.7 });
  });
  it("delete and clear", () => {
    expect(one("delete box 5")).toMatchObject({ type: "delete", target: { n: 5 } });
    expect(one("get rid of the last circle")).toMatchObject({ type: "delete", target: { shape: "ellipse", ordinal: "last" } });
    expect(one("remove all arrows")).toMatchObject({ type: "delete", target: { kind: "all", shape: "arrow" } });
    expect(one("delete everything")).toMatchObject({ type: "clear" });
    expect(one("clear the canvas")).toMatchObject({ type: "clear" });
  });
  it("history, view, selection, help", () => {
    expect(one("undo")).toEqual({ type: "undo", times: 1 });
    expect(one("undo that")).toEqual({ type: "undo", times: 1 });
    expect(one("redo twice")).toEqual({ type: "redo", times: 2 });
    expect(one("zoom to fit")).toEqual({ type: "zoomToFit" });
    expect(one("show everything")).toEqual({ type: "zoomToFit" });
    expect(one("select all boxes")).toMatchObject({ type: "select", target: { kind: "all", shape: "rectangle" } });
    expect(one("deselect")).toEqual({ type: "deselect" });
    expect(one("what can I say")).toEqual({ type: "help" });
  });
  it("rejects nonsense", () => {
    expect(parse("make it pop a bit").ok).toBe(false);
    expect(parse("the weather is nice").ok).toBe(false);
    expect(parse("").ok).toBe(false);
  });
});

describe("layout commands", () => {
  it("tidy up", () => {
    expect(one("tidy up")).toEqual({ type: "tidy" });
    expect(one("clean up the diagram")).toEqual({ type: "tidy" });
    expect(one("arrange everything nicely")).toEqual({ type: "tidy" });
  });
  it("arrange in a column or row", () => {
    expect(one("move client and gateway below each other")).toMatchObject({
      type: "arrange",
      layout: "column",
      target: { kind: "list", items: [{ label: "client" }, { label: "gateway" }] },
    });
    expect(one("put 2, 3 and 4 side by side")).toMatchObject({ type: "arrange", layout: "row", target: { kind: "list" } });
    expect(one("line up 1 and 2")).toMatchObject({ type: "arrange", layout: "row" });
  });
  it("routes containment and guessed labels to the language model", () => {
    const r = parse("create a public and private key for gateway");
    expect(r.ok && r.confident).toBe(false);
    const ok = parse("add a box called login");
    expect(ok.ok && ok.confident).toBe(true);
  });
});

describe("compound utterances", () => {
  it("create then connect", () => {
    expect(cmds("add a blue box called login to the right and connect them")).toMatchObject([
      { type: "create", labels: ["Login"] },
      { type: "connect", chain: [{ kind: "pronoun", plural: true }] },
    ]);
  });
  it("ASR-style punctuation", () => {
    expect(cmds("Add a box called Payment. Then make it green.")).toMatchObject([
      { type: "create", labels: ["Payment"] },
      { type: "style", style: { color: { name: "green" } } },
    ]);
  });
});
