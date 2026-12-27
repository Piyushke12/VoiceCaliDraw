import { describe, expect, it } from "vitest";
import { lowSignal } from "../speech/signal";

describe("lowSignal (is a heard sentence worth a request?)", () => {
  it("drops empty and stray-sound transcripts", () => {
    expect(lowSignal("")).toBe("too short");
    expect(lowSignal(" . ")).toBe("too short");
    expect(lowSignal("a")).toBe("too short");
  });
  it("drops what the recogniser itself is unsure about", () => {
    expect(lowSignal("add a box", 0.3)).toBe("low confidence");
  });
  it("sends normal speech, including one word, and speech with no confidence reported", () => {
    expect(lowSignal("undo", 0.9)).toBeNull();
    expect(lowSignal("add a queue")).toBeNull();
    expect(lowSignal("add a queue", 0)).toBeNull();
  });
});
