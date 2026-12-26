import { describe, expect, it } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { HandleRegistry } from "./handles";

const box = (id: string, handle?: number) => ({ id, type: "rectangle", isDeleted: false, customData: handle ? { handle } : undefined }) as unknown as ExcalidrawElement;

describe("HandleRegistry", () => {
  it("never reuses a number while shapes exist, and restores numbers saved on elements (undo of a clear)", () => {
    const r = new HandleRegistry();
    r.sync([box("a", 7), box("b")]);
    expect(r.get("a")).toBe(7);
    expect(r.get("b")).toBe(8);
    // after an empty canvas the app swaps in a fresh registry; undo brings elements back with their saved numbers
    const fresh = new HandleRegistry();
    fresh.sync([box("a", 7), box("b", 8)]);
    expect([fresh.get("a"), fresh.get("b"), fresh.next]).toEqual([7, 8, 9]);
  });
});
