import { describe, expect, it } from "vitest";
import { repairCommands } from "./intent";

describe("repairCommands", () => {
  it("strips empty values and fields that don't belong to the action", () => {
    const out = repairCommands([
      { action: "connect", from: ["A"], to: ["#45"], both_ways: true, link: "", axis: "horizontal", name: "", theme: "light" },
      { action: "canvas", theme: "dark" },
    ]);
    expect(out).toEqual([{ action: "connect", from: ["A"], to: ["#45"], both_ways: true }, { action: "canvas", theme: "dark" }]);
  });
});
