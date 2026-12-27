import { describe, expect, it } from "vitest";
import { EXAMPLES } from "../../server/intent";
import { toCommands } from "../llm/client";
import type { LlmCommand } from "../llm/types";
import { compileDsl, compileLine, printCommand } from "./dsl";

const one = (line: string) => {
  const r = compileDsl(line);
  expect(r.errors).toEqual([]);
  return r.commands;
};

describe("compile", () => {
  it("creates boxes, with shapes, containment and styling", () => {
    expect(one('+ "Server", "DB"')).toEqual([{ action: "create", labels: ["Server", "DB"] }]);
    expect(one('+ ellipse "Cache" in=#7')).toEqual([{ action: "create", shape: "ellipse", labels: ["Cache"], position: "inside", relative_to: "#7" }]);
    expect(one("+ count=3 layout=column")).toEqual([{ action: "create", count: 3, layout: "column" }]);
    expect(one('+ "Login" fill=#1864ab line=dashed nofill=on')).toEqual([
      { action: "create", labels: ["Login"], background_color: "#1864ab", stroke_style: "dashed", no_fill: true },
    ]);
  });

  it("accepts bare names, shape aliases and the words a person would type", () => {
    expect(one("+ Server, Prisma ORM")).toEqual([{ action: "create", labels: ["Server", "Prisma ORM"] }]);
    expect(one("+ box Login")).toEqual([{ action: "create", shape: "rectangle", labels: ["Login"] }]);
    expect(one("+ circle DB")).toEqual([{ action: "create", shape: "ellipse", labels: ["DB"] }]);
    expect(one("Client -> Server")).toEqual([{ action: "connect", from: ["Client"], to: ["Server"] }]);
  });

  it("connects: lists, chains, both ways, labels", () => {
    expect(one('"Client", "Gateway" -> "Server" label=CEK')).toEqual([{ action: "connect", from: ["Client", "Gateway"], to: ["Server"], arrow_label: "CEK" }]);
    expect(one('#1 -> #2 -> #3')).toEqual([
      { action: "connect", from: ["#1"], to: ["#2"] },
      { action: "connect", from: ["#2"], to: ["#3"] },
    ]);
    expect(one('"A" <-> "B" label="HTTP request" line=dotted')).toEqual([
      { action: "connect", from: ["A"], to: ["B"], both_ways: true, arrow_label: "HTTP request", stroke_style: "dotted" },
    ]);
  });

  it("refers to arrows as #A~>#B", () => {
    expect(one('= #4~>#1, #5~>#1 text="CEK"')).toEqual([{ action: "relabel", targets: ["arrow #4 -> #1", "arrow #5 -> #1"], text: "CEK" }]);
    expect(one("set #27~>#24 line=dashed")).toEqual([{ action: "style", targets: ["arrow #27 -> #24"], stroke_style: "dashed" }]);
  });

  it("covers the other actions", () => {
    expect(one("- #3, #4")).toEqual([{ action: "delete", targets: ["#3", "#4"] }]);
    expect(one("mv #19, #20 left=#17")).toEqual([{ action: "move", targets: ["#19", "#20"], position: "left", relative_to: "#17" }]);
    expect(one("mv #5 x=400 y=100")).toEqual([{ action: "move", targets: ["#5"], x: 400, y: 100 }]);
    expect(one("nudge #5 dir=left amount=200")).toEqual([{ action: "nudge", targets: ["#5"], position: "left", amount: 200 }]);
    expect(one("scale it factor=1.4")).toEqual([{ action: "resize", targets: ["it"], factor: 1.4 }]);
    expect(one("shape #5 to=diamond")).toEqual([{ action: "change_type", targets: ["#5"], shape: "diamond" }]);
    expect(one("arrange #1, #2 layout=column")).toEqual([{ action: "arrange", targets: ["#1", "#2"], layout: "column" }]);
    expect(one("align #1, #2 to=middle")).toEqual([{ action: "align", targets: ["#1", "#2"], align: "middle" }]);
    expect(one("flip #1 axis=horizontal")).toEqual([{ action: "flip", targets: ["#1"], axis: "horizontal" }]);
    expect(one('frame #1, #2 name="Backend"')).toEqual([{ action: "frame", targets: ["#1", "#2"], name: "Backend" }]);
    expect(one("canvas bg=#f8f9fa grid=on theme=dark")).toEqual([{ action: "canvas", background_color: "#f8f9fa", grid: true, theme: "dark" }]);
    expect(one("undo 2")).toEqual([{ action: "undo", times: 2 }]);
    expect(one("tidy")).toEqual([{ action: "tidy" }]);
    expect(one("set all:arrow end=triangle arrowtype=elbow")).toEqual([{ action: "style", targets: ["all:arrow"], end_arrowhead: "triangle", arrow_type: "elbow" }]);
  });

  it("handles multi-line output, comments, fences and 'none'", () => {
    const r = compileDsl('```\n// two things\n+ "A"\n\n"A" -> "B"\n```');
    expect(r.errors).toEqual([]);
    expect(r.commands.map((c) => c.action)).toEqual(["create", "connect"]);
    expect(compileDsl("none")).toEqual({ commands: [], errors: [] });
    expect(compileDsl("")).toEqual({ commands: [], errors: [] });
  });

  it("quoted names may contain anything", () => {
    expect(one('+ "A -> B, ok=1 // not a comment"')).toEqual([{ action: "create", labels: ["A -> B, ok=1 // not a comment"] }]);
    expect(one('= #1 text="say \\"hi\\""')).toEqual([{ action: "relabel", targets: ["#1"], text: 'say "hi"' }]);
  });

  it("reports bad lines and keeps the good ones", () => {
    const r = compileDsl('+ "A"\nfrobnicate #1\nset #1 color=chartreuse\n"A" ->\nmv #1\n+ "B"');
    expect(r.commands.map((c) => c.action)).toEqual(["create", "create"]);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
    expect(r.errors[1].message).toMatch(/color= must be one of/);
    expect(() => compileLine('+ "oops')).toThrow(/unterminated/);
  });
});

describe("print", () => {
  it("prints readable lines", () => {
    expect(printCommand({ action: "connect", from: ["Client", "Gateway"], to: ["#1"], arrow_label: "HTTP request", both_ways: true })).toBe('"Client", "Gateway" <-> #1 label="HTTP request"');
    expect(printCommand({ action: "relabel", targets: ["arrow #4 -> #1"], text: "CEK" })).toBe("= #4~>#1 text=CEK");
    expect(printCommand({ action: "create", shape: "rectangle", labels: ["Prisma ORM"], position: "inside", relative_to: "#7" })).toBe('+ "Prisma ORM" in=#7');
  });

  const norm = (c: LlmCommand): LlmCommand => (c.action === "create" && c.shape === "rectangle" ? (({ shape: _s, ...rest }) => rest as LlmCommand)(c) : c);

  it("round-trips every few-shot example (command → DSL → command)", () => {
    for (const ex of EXAMPLES) {
      const printed = ex.out.commands.map(printCommand).join("\n");
      const back = compileDsl(printed);
      expect(back.errors, printed).toEqual([]);
      expect(back.commands, `${ex.text}\n${printed}`).toEqual(ex.out.commands.map(norm));
    }
  });

  it("the compiled commands become the same executable commands as before", () => {
    for (const ex of EXAMPLES) {
      const viaDsl = toCommands(compileDsl(ex.out.commands.map(printCommand).join("\n")).commands);
      expect(viaDsl, ex.text).toEqual(toCommands(ex.out.commands));
    }
  });
});

describe("create statements are strict about labels", () => {
  it("rejects the canvas-listing style that used to create boxes called Inside and #3", () => {
    const r = compileDsl('+ rectangle "Retry Policy" x=1 y=2 inside #3');
    expect(r.commands).toHaveLength(0);
    expect(r.errors).toHaveLength(1);
    expect(compileDsl('+ "Retry Policy" in=#3').errors).toHaveLength(0);
    expect(compileDsl("+ Server").commands).toHaveLength(1);
  });
});

describe("strays", () => {
  it("compiles to the strays action and takes no targets", async () => {
    const { compileDsl: compile } = await import("./dsl");
    const ok = compile("strays");
    expect(ok.errors).toEqual([]);
    expect(ok.commands[0]).toMatchObject({ action: "strays" });
    expect(compile("strays #3").errors.length).toBeGreaterThan(0);
  });
});
