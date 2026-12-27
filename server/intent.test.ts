import { describe, expect, it } from "vitest";
import { EXAMPLES, intentTurns, printAnswer, SYSTEM_PROMPT } from "./intent";

describe("one request = examples + recent conversation + the new line", () => {
  const canvas = ['#1 rectangle "Server" x=1 y=1 w=1 h=1', "selected: none"];
  it("puts the conversation between the examples and the request, and the canvas only on the newest turn", () => {
    const turns = intentTurns(canvas, "yes", [
      { role: "user", text: "is this ok" },
      { role: "assistant", text: 'say "Add a queue?"' },
    ]);
    const n = EXAMPLES.length * 2;
    expect(turns).toHaveLength(n + 3);
    expect(turns[n]).toEqual({ role: "user", text: "Said: is this ok" });
    expect(turns[n + 1]).toEqual({ role: "model", text: 'say "Add a queue?"' });
    expect(turns[n + 2].text).toContain('#1 rectangle "Server"');
    expect(turns[n + 2].text).toContain("Said: yes");
    expect(turns.slice(n, n + 2).some((t) => t.text.includes("Canvas:"))).toBe(false);
  });
  it("works without history", () => {
    expect(intentTurns(canvas, "hi").length).toBe(EXAMPLES.length * 2 + 1);
  });
  it("prints answers as commands then say lines, or none", () => {
    expect(printAnswer([], ["Hello"])).toBe('say "Hello"');
    expect(printAnswer([])).toBe("none");
  });
  it("tells the model how to talk back", () => {
    expect(SYSTEM_PROMPT).toContain("Talking back");
  });
});
