import { describe, expect, it } from "vitest";
import { findPart } from "./resolve";

describe("findPart (replace part of a label)", () => {
  const label = "HTTP Connection (chunk by chunk)";
  it("finds exact text, ignoring case", () => {
    const h = findPart(label, "Chunk By Chunk")!;
    expect(label.slice(h.start, h.end)).toBe("chunk by chunk");
  });
  it("finds the words that sound most like what was said", () => {
    const h = findPart(label, "chunk bar chunk")!;
    expect(label.slice(h.start, h.end)).toBe("chunk by chunk");
  });
  it("gives up when nothing is close", () => {
    expect(findPart(label, "banana split")).toBeNull();
  });
});
