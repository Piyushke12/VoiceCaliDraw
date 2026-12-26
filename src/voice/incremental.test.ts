import { describe, expect, it } from "vitest";
import { applyCorrections, DEFAULT_CONFIG, Segmenter } from "./incremental";

describe("applyCorrections", () => {
  it("replaces the last words after a correction marker", () => {
    expect(applyCorrections("make it blue no red").text).toBe("make it red");
    expect(applyCorrections("connect login to dashboard no signup").text).toBe("connect login to signup");
    expect(applyCorrections("connect login to dashboard i mean to signup").text).toBe("connect login to signup");
  });
  it("replaces everything when the correction is a new command", () => {
    expect(applyCorrections("add a box actually draw a circle").text).toBe("draw a circle");
  });
  it("cancels on 'scratch that'", () => {
    expect(applyCorrections("add a blue box scratch that")).toEqual({ text: "", cancelled: true });
  });
  it("leaves style words alone", () => {
    expect(applyCorrections("make it no fill").text).toBe("make it no fill");
    expect(applyCorrections("there is no box").text).toBe("there is no box");
    expect(applyCorrections("no").text).toBe("no");
  });
});

/** Feeds words one by one (like interim results) and returns the Segmenter plus a clock. */
function speak(seg: Segmenter, text: string, t0: number, stepMs = 150) {
  const words = text.split(" ");
  let t = t0;
  for (let i = 1; i <= words.length; i++) {
    seg.update(words.slice(0, i).join(" "), t);
    t += stepMs;
  }
  return t - stepMs;
}

describe("Segmenter", () => {
  const poll = (seg: Segmenter, now: number, llm = false, silentMs: number | null = null) => seg.poll({ now, silentMs, llm });

  it("commits a complete command after a short pause, not before", () => {
    const seg = new Segmenter();
    const end = speak(seg, "make it red", 0);
    expect(poll(seg, end + 100).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.completeMs + 10).commit).toBe("make it red");
    // nothing left over for the recognizer's later final result
    expect(seg.finalize("make it red").text).toBe("");
  });

  it("waits longer when the sentence is obviously unfinished", () => {
    const seg = new Segmenter();
    const end = speak(seg, "connect login to", 0);
    expect(poll(seg, end + 600).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.danglingMs + 10).commit).toBe("connect login to");
  });

  it("treats a trailing lone letter as a word still being recognised", () => {
    const seg = new Segmenter();
    const end = speak(seg, "client and gateway are sending c", 0);
    expect(poll(seg, end + 1000, true).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.danglingMs + 10, true).commit).toBe("client and gateway are sending c");
  });

  it("waits a long time after a command that still needs a second shape", () => {
    const seg = new Segmenter();
    const end = speak(seg, "connect server", 0);
    expect(poll(seg, end + 1200).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.incompleteMs + 10).commit).toBe("connect server");
  });

  it("leaves a lone unrecognised word to the recognizer", () => {
    const seg = new Segmenter();
    const end = speak(seg, "okay", 0);
    expect(poll(seg, end + 5000, true).commit).toBeUndefined();
    expect(seg.finalize("okay").text).toBe("okay");
  });

  it("waits for a label after a bare 'add a box'", () => {
    const seg = new Segmenter();
    const end = speak(seg, "add a box", 0);
    expect(poll(seg, end + 400).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.openCreateMs + 10).commit).toBe("add a box");
  });

  it("runs the first clause while the second is still being spoken", () => {
    const seg = new Segmenter();
    let t = speak(seg, "make it red and connect it to", 0);
    t += 400; // stable
    const out = poll(seg, t);
    expect(out.commit).toBe("make it red");
    expect(seg.view()).toEqual({ done: "make it red and", tail: "connect it to" });
    // the final recognizer text only leaves the unprocessed part
    expect(seg.finalize("make it red and connect it to login").text).toBe("connect it to login");
  });

  it("treats a transcript that no longer starts with what was run as a new utterance", () => {
    const seg = new Segmenter();
    let t = speak(seg, "make it red", 0);
    expect(poll(seg, t + DEFAULT_CONFIG.completeMs + 10).commit).toBe("make it red");
    // the recognizer starts over with different words and no final result in between
    t = speak(seg, "add a green circle called cache", t + 1000);
    expect(poll(seg, t + DEFAULT_CONFIG.completeMs + 10).commit).toBe("add a green circle called cache");
    // but a recognizer that only re-words a bit keeps the count
    const seg2 = new Segmenter();
    t = speak(seg2, "add a login box and make it red", 0);
    expect(poll(seg2, t + 400).commit).toBe("add a login box"); // first clause runs
    seg2.update("add a login box and make it read", t + 100);
    expect(seg2.view().done).toContain("add a login box");
  });

  it("does not split a list ('a login and a signup box')", () => {
    const seg = new Segmenter();
    let t = speak(seg, "add a login and a signup box", 0);
    t += 100;
    expect(poll(seg, t).commit).toBeUndefined();
  });

  it("only previews words that survived several updates", () => {
    const seg = new Segmenter();
    seg.update("make it", 0);
    seg.update("make it red", 100);
    seg.update("make it read", 200); // recognizer rewrites the last word
    const out = poll(seg, 210);
    expect(out.preview).toBe("make it");
  });

  it("honours self-correction when committing", () => {
    const seg = new Segmenter();
    const end = speak(seg, "make it blue no red", 0);
    expect(poll(seg, end + 400).commit).toBe("make it red");
  });

  it("drops a cancelled command", () => {
    const seg = new Segmenter();
    const end = speak(seg, "add a blue box scratch that", 0);
    expect(poll(seg, end + 400).cancelled).toBe(true);
  });

  it("never commits earlier than the transcript pause, even if the mic is silent (text lags the audio)", () => {
    const seg = new Segmenter();
    const end = speak(seg, "add a red diamond", 0);
    // mic has been silent for a second, but the recognizer may still be about to deliver "called check"
    expect(poll(seg, end + 130, false, 1000).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.openCreateMs + 10, false, 1000).commit).toBe("add a red diamond");
  });

  it("lets the mic delay a commit while it still hears voice, but not forever", () => {
    const seg = new Segmenter();
    const end = speak(seg, "make it red", 0);
    expect(poll(seg, end + DEFAULT_CONFIG.completeMs + 10, false, 50).commit).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.completeMs + DEFAULT_CONFIG.vadGraceMs + 10, false, 50).commit).toBe("make it red");
  });

  it("without a language model, unparseable text is left for the recognizer's final result", () => {
    const seg = new Segmenter();
    const end = speak(seg, "blah blah blah", 0);
    expect(poll(seg, end + 3000, false).commit).toBeUndefined();
    // …but with a language model available it is sent after the pause
    expect(poll(seg, end + DEFAULT_CONFIG.unparsedMs + 10, true).commit).toBe("blah blah blah");
  });

  it("asks for a speculative language-model call once unparseable text settles", () => {
    const seg = new Segmenter();
    const said = "so the server is using prisma orm for queries";
    const end = speak(seg, said, 0);
    expect(poll(seg, end + 100, true).speculate).toBeUndefined();
    expect(poll(seg, end + DEFAULT_CONFIG.speculateMs + 10, true).speculate).toBe(said);
    expect(poll(seg, end + DEFAULT_CONFIG.speculateMs + 20, true).speculate).toBeUndefined(); // only once
  });

  it("limits speculative calls: at most one per gap, and none for what the local rules already understand", () => {
    const seg = new Segmenter();
    let t = speak(seg, "so the server is using prisma orm for queries", 0);
    expect(poll(seg, t + DEFAULT_CONFIG.speculateMs + 10, true).speculate).toBeDefined();
    t = speak(seg, "so the server is using prisma orm for queries today", t + 100);
    expect(poll(seg, t + DEFAULT_CONFIG.speculateMs + 10, true).speculate).toBeUndefined(); // too soon after the last one
    const seg2 = new Segmenter();
    const e2 = speak(seg2, "client and gateway call server", 0);
    expect(poll(seg2, e2 + 1000, true).speculate).toBeUndefined(); // local rules handle it: no model call
  });
});
