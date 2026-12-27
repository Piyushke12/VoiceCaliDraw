import { describe, expect, it } from "vitest";
import { canvasHandles, checkCommands } from "./validate";

const canvas = ['#6   rectangle "Backend"  x=1 y=2 w=3 h=4', '#8   rectangle "Worker"   x=1 y=2 w=3 h=4', "arrow #6 -> #8", "selected: none"];

describe("checkCommands", () => {
  it("reads the numbers from the canvas listing (not from arrows or the selection)", () => {
    expect([...canvasHandles(canvas)]).toEqual([6, 8]);
  });
  it("keeps commands about shapes that exist", () => {
    const r = checkCommands([{ action: "delete", targets: ["#8"] }, { action: "connect", from: ["#6"], to: ["New Box"] }], canvas);
    expect(r.commands).toHaveLength(2);
    expect(r.dropped).toEqual([]);
  });
  it("drops a command that mentions a number that is not there, and says why", () => {
    const r = checkCommands([{ action: "delete", targets: ["#99"] }, { action: "style", targets: ["#6"], color: "blue" }], canvas);
    expect(r.commands).toHaveLength(1);
    expect(r.dropped[0]).toMatch(/#99/);
  });
  it("checks both ends of an arrow reference", () => {
    expect(checkCommands([{ action: "delete", targets: ["#6~>#8"] }], canvas).commands).toHaveLength(1);
    expect(checkCommands([{ action: "delete", targets: ["#6~>#9"] }], canvas).commands).toHaveLength(0);
  });
});
