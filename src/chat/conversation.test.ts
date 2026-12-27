import { describe, expect, it } from "vitest";
import { toHistory, type Message } from "./conversation";

const u = (id: number, text: string): Message => ({ id, at: id, role: "user", text, status: "done" });
const a = (id: number, raw: string, extra: Partial<Message> = {}): Message => ({ id, at: id, role: "assistant", text: "", raw, status: "done", ...extra });

describe("toHistory", () => {
  it("sends both sides of the recent conversation, in order", () => {
    const h = toHistory([u(1, "add a server"), a(2, '+ "Server"'), u(3, "is this right"), a(4, 'say "Looks fine."')]);
    expect(h.map((x) => x.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(h[1].text).toBe('+ "Server"');
  });
  it("sends 'none' for an answer that did nothing, and tells the model what failed", () => {
    const h = toHistory([u(1, "hmm"), a(2, ""), u(3, "delete it"), a(4, "- #9", { issues: ["There's no number 9"] })]);
    expect(h[1].text).toBe("none");
    expect(h[3].text).toContain("# the app could not do this: There's no number 9");
  });
  it("keeps only the last turns and starts with something the user said", () => {
    const msgs: Message[] = [];
    for (let i = 0; i < 10; i++) msgs.push(i % 2 === 0 ? u(i, `u${i}`) : a(i, `a${i}`));
    const h = toHistory(msgs, 5);
    expect(h[0].role).toBe("user");
    expect(h.length).toBeLessThanOrEqual(5);
  });
  it("leaves out an answer that is still being written", () => {
    expect(toHistory([u(1, "x"), { ...a(2, "partial"), status: "working" }]).length).toBe(1);
  });
});
