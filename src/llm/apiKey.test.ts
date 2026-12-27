import { describe, expect, it } from "vitest";
import { looksLikeKey, maskKey } from "./apiKey";

describe("api key helpers", () => {
  it("recognises an AI Studio key shape", () => {
    expect(looksLikeKey("AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q")).toBe(true);
    expect(looksLikeKey("  AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q  ")).toBe(true);
    expect(looksLikeKey("sk-123")).toBe(false);
    expect(looksLikeKey("")).toBe(false);
  });
  it("masks all but the ends", () => {
    expect(maskKey("AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q")).toBe("AIza…5p6Q");
    expect(maskKey("short")).toBe("••••");
  });
});
