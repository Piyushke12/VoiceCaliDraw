import { describe, expect, it } from "vitest";
import { buildSessionReport, describeElements, fixtureSkeleton, type ReportElement } from "./sessionReport";
import type { TraceEvent } from "../core/trace";

const el = (p: Partial<ReportElement> & { id: string; type: string }): ReportElement => ({ x: 0, y: 0, width: 100, height: 50, ...p });
const handles: Record<string, number> = { a: 1, b: 2, arr: 3 };

const elements: ReportElement[] = [
  el({ id: "a", type: "rectangle", x: 10, y: 20 }),
  el({ id: "ta", type: "text", containerId: "a", originalText: "Backend" }),
  el({ id: "b", type: "rectangle", x: 300 }),
  el({ id: "tb", type: "text", containerId: "b", text: "Queue" }),
  el({ id: "arr", type: "arrow", startBinding: { elementId: "a" }, endBinding: { elementId: "b" } }),
  el({ id: "tarr", type: "text", containerId: "arr", text: "jobs" }),
  el({ id: "g", type: "rectangle", customData: { ghost: true } }),
  el({ id: "dead", type: "rectangle", isDeleted: true }),
];

describe("describeElements", () => {
  const lines = describeElements({ elements, handleOf: (id) => handles[id] });
  it("labels shapes with their number and text, and arrows with their ends", () => {
    expect(lines[0]).toContain('#1 rectangle “Backend”');
    expect(lines.find((l) => l.startsWith("arrow"))).toContain('#1 “Backend” -> #2 “Queue”');
    expect(lines.find((l) => l.startsWith("arrow"))).toContain("label “jobs”");
  });
  it("hides deleted shapes and bound labels, and marks ghost previews", () => {
    expect(lines.some((l) => l.includes("dead"))).toBe(false);
    expect(lines.filter((l) => l.includes("text")).length).toBe(0);
    expect(lines.some((l) => l.includes("[ghost preview]"))).toBe(true);
  });
});

describe("fixtureSkeleton", () => {
  const ev = (t: number, kind: TraceEvent["kind"], data: Record<string, unknown>): TraceEvent => ({ t, kind, data });
  it("turns recorded words into a replay fixture", () => {
    const s = fixtureSkeleton([ev(1000, "interim", { text: "tell me" }), ev(1300, "interim", { text: "tell me more" }), ev(2500, "final", { text: "tell me more" }), ev(3000, "typed", { raw: "ask: hi", text: "hi" })], { mode: "auto", handsFree: true });
    expect(s).toContain('{ at: 0, interim: "tell me" }');
    expect(s).toContain('{ at: 300, interim: "tell me more" }');
    expect(s).toContain('{ at: 1500, final: "tell me more" }');
    expect(s).toContain('{ at: 2000, typed: "ask: hi" }');
    expect(s).toContain("handsFree: true");
  });
  it("says so when nothing was recorded", () => {
    expect(fixtureSkeleton([], {})).toContain("no speech or typed input");
  });
});

describe("buildSessionReport", () => {
  it("has every section a bug report needs", () => {
    const md = buildSessionReport({
      now: Date.UTC(2026, 11, 27, 12, 0, 0),
      userAgent: "test",
      viewport: "1200x800",
      settings: { chatMode: "auto" },
      session: { handsFree: true },
      llm: { model: "gemini-x", calls: 3 },
      history: [{ at: Date.UTC(2026, 11, 27, 12, 0, 1), said: "add a box", result: "Created 1", ok: true, dsl: '+ "Box"' }],
      chat: [{ at: Date.UTC(2026, 11, 27, 12, 0, 2), role: "assistant", text: "Use a queue.", proposal: { state: "pending", dsl: '+ "Queue"' } }],
      canvasSummary: ['#1 rectangle "Backend"'],
      elements,
      handleOf: (id) => handles[id],
      trace: [{ t: Date.UTC(2026, 11, 27, 12, 0, 1), kind: "typed", data: { raw: "add a box", text: "add a box" } }],
    });
    for (const h of ["## Settings and state", "## Chat conversation", "## Voice / typed commands", "## Event timeline", "## What the AI sees", "## Canvas (", "## Replay fixture skeleton"]) expect(md).toContain(h);
    expect(md).toContain("Use a queue.");
    expect(md).toContain('+ "Queue"');
    expect(md).toContain("“add a box” → OK: Created 1");
    expect(md).toContain("gemini-x");
  });
  it("cannot be broken out of its code fences by pasted text", () => {
    const md = buildSessionReport({
      now: 0, userAgent: "", viewport: "", settings: {}, session: {}, llm: { model: null, calls: 0 },
      history: [{ at: 0, said: "x", result: "y", ok: false, dsl: "```\nevil\n```" }], chat: [], canvasSummary: [], elements: [], handleOf: () => undefined, trace: [],
    });
    expect(md.match(/```/g)!.length % 2).toBe(0);
    expect(md).not.toContain("```\nevil");
  });
});
