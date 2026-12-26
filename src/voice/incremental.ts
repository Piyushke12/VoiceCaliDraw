// Real-time turn-taking for voice commands.
//
// The browser only reports a finished utterance after its own (long, fixed)
// silence timeout. This module watches the live interim transcript instead and
// decides, word by word, what can already be acted on:
//
//  - pause commit      a short pause ends a command; how short depends on whether
//                      the words so far already form a complete command
//  - clause commit     "draw a box and connect it": the first clause runs while
//                      the second is still being spoken
//  - stable words      the recognizer rewrites its last words; only words that
//                      stayed the same across updates are previewed / committed
//  - self-correction   "make it blue, no red" / "scratch that" edit the words
//                      that have not been committed yet
//
// Everything here is pure (time is passed in), so it is unit-tested.
import { VERBS } from "../nlu/lexicon";
import { normalize } from "../nlu/normalize";
import { parseFast as parse } from "../nlu/fast";
import { parse as parseRules, splitClauses } from "../nlu/parse";

export interface SegmenterConfig {
  /** Pause after a complete command the rules fully understand. */
  completeMs: number;
  /** Pause after a complete command that will go to the language model. */
  llmMs: number;
  /** Pause after words the rules can't parse (language model decides). */
  unparsedMs: number;
  /** Pause after a command that parses but can't run yet ("connect server": needs a second shape). */
  incompleteMs: number;
  /** Pause after a dangling word ("connect it to", "and"): more is coming. */
  danglingMs: number;
  /** Pause after "add a box": a label usually follows. */
  openCreateMs: number;
  /** Pause after a lone name ("server"): people often think aloud, so wait a little longer than for a full command. */
  bareMs: number;
  /** Recognizer must have been quiet this long before we trust the text. */
  settleMs: number;
  /** Text unchanged this long, language model needed → start a speculative call. */
  speculateMs: number;
  /** At most one speculative call this often (each pause mid-sentence would otherwise start one). */
  speculateGapMs: number;
  /** Interim updates a word must survive to count as stable. */
  stableUpdates: number;
  /** The mic counts as "still hearing voice" if it heard some within this long. */
  voiceHoldMs: number;
  /** If the mic still hears "voice" but the text stopped changing this long past the pause, commit anyway. */
  vadGraceMs: number;
}

export const DEFAULT_CONFIG: SegmenterConfig = {
  completeMs: 320,
  llmMs: 550,
  unparsedMs: 1100,
  incompleteMs: 1800,
  danglingMs: 1600,
  openCreateMs: 700,
  bareMs: 600,
  settleMs: 120,
  speculateMs: 450,
  speculateGapMs: 2000,
  stableUpdates: 2,
  voiceHoldMs: 200,
  vadGraceMs: 1200,
};

const DANGLING = new Set([
  "and", "then", "also", "to", "the", "a", "an", "of", "with", "for", "in", "into", "inside", "on", "onto", "at", "by", "as",
  "from", "between", "called", "named", "labeled", "labelled", "saying", "says", "that", "each", "other", "it", "them", "this",
  "its", "their", "my", "your", "is", "are", "was", "be", "or", "next", "below", "above", "under", "over", "left", "right",
  "make", "add", "draw", "create", "connect", "move", "put", "place", "change", "turn", "set", "give", "write",
]);

const JOINERS = new Set(["and", "then", "also"]);

export const wordsOf = (t: string) => t.trim().split(/\s+/).filter(Boolean);
const bare = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, "");

// ───────────────────────────── self-correction ─────────────────────────────

const CANCEL = /(?:^| )(?:scratch that|forget that|cancel that|never ?mind that|ignore that|disregard that|scrap that)$/;

/** Markers that replace the words before them. Longest first. */
const MARKERS: string[][] = [
  ["no", "wait"],
  ["wait", "no"],
  ["or", "rather"],
  ["i", "meant"],
  ["i", "mean"],
  ["make", "that"],
  ["sorry"],
  ["actually"],
  ["rather"],
  ["correction"],
  ["no"],
];
/** "no fill", "no border"… are style words, and "is no"/"with no" are not corrections. */
const NO_NEXT = new Set(["fill", "border", "outline", "stroke", "label", "text", "arrow", "arrows", "background", "color", "colour", "line", "lines"]);
const NO_PREV = new Set(["is", "are", "was", "with", "has", "have", "had", "there", "of", "and", "or", "the", "a", "an", "to", "in", "on", "for", "no"]);

function markerAt(words: string[], i: number): number {
  for (const m of MARKERS) {
    if (m.every((w, k) => bare(words[i + k] ?? "") === w)) {
      if (m.length === 1 && m[0] === "no") {
        const next = bare(words[i + 1] ?? "");
        const prev = bare(words[i - 1] ?? "");
        if (NO_NEXT.has(next) || NO_PREV.has(prev)) return 0;
      }
      return m.length;
    }
  }
  return 0;
}

/**
 * "make it blue no red" → "make it red"; "draw a login box i mean a signup box" →
 * "draw a signup box"; "… scratch that" → cancelled.
 */
export function applyCorrections(text: string): { text: string; cancelled: boolean } {
  const words = wordsOf(text);
  if (CANCEL.test(words.map(bare).join(" "))) return { text: "", cancelled: true };
  let result: string[] = [];
  let i = 0;
  // words before the first marker
  while (i < words.length && !(i > 0 && markerAt(words, i))) result.push(words[i++]);
  while (i < words.length) {
    i += markerAt(words, i);
    const fix: string[] = [];
    while (i < words.length && !markerAt(words, i)) fix.push(words[i++]);
    if (!fix.length) continue;
    if (VERBS.has(bare(fix[0])) || fix.length >= result.length) result = fix;
    else result = [...result.slice(0, result.length - fix.length), ...fix];
  }
  return { text: result.join(" "), cancelled: false };
}

// ───────────────────────────── segmenter ─────────────────────────────

export interface PollInput {
  now: number;
  /** ms since the microphone last heard voice; null when no level meter is running. */
  silentMs: number | null;
  /** A language model is available for text the rules can't handle. */
  llm: boolean;
}

export interface PollOutput {
  /** Text that should be executed now. */
  commit?: string;
  /** The speaker took it back ("scratch that"): nothing to run. */
  cancelled?: boolean;
  /** Settled text the rules can't fully handle: worth a speculative language-model call. */
  speculate?: string;
  /** Stable words not yet committed (for the live preview). */
  preview: string;
}

export class Segmenter {
  private words: string[] = [];
  private counts: number[] = [];
  private committed = 0;
  private changedAt = 0;
  private specText = "";
  private specAt = -Infinity;
  /** Number of commits since the last reset (lets the caller know something already ran). */
  commits = 0;

  constructor(private cfg: SegmenterConfig = DEFAULT_CONFIG) {}

  reset() {
    this.words = [];
    this.counts = [];
    this.committed = 0;
    this.specText = "";
    this.specAt = -Infinity;
    this.commits = 0;
  }

  /** Feed the latest interim transcript of the current utterance. */
  update(text: string, now: number) {
    const next = wordsOf(text);
    const same = next.length === this.words.length && next.every((w, i) => bare(w) === bare(this.words[i]));
    if (same) {
      this.counts = this.counts.map((c) => c + 1); // re-emitted unchanged: more evidence
      return;
    }
    this.counts = next.map((w, i) => (this.words[i] !== undefined && bare(this.words[i]) === bare(w) ? this.counts[i] + 1 : 1));
    // A transcript that no longer starts with what we already ran is a new utterance (the recognizer restarted
    // without a final result): start counting from its first word instead of skipping words that were never run.
    const k = Math.min(this.committed, next.length);
    let mismatched = 0;
    for (let i = 0; i < k; i++) if (bare(next[i]) !== bare(this.words[i])) mismatched++;
    if (this.committed > 0 && mismatched * 2 > k) this.committed = 0;
    this.words = next;
    this.changedAt = now;
    if (this.committed > next.length) this.committed = next.length;
  }

  /** What the recognizer's final transcript leaves unprocessed. Resets the segmenter. */
  finalize(finalText: string): { text: string; cancelled: boolean; hadCommits: boolean } {
    const w = wordsOf(finalText);
    const had = this.commits > 0;
    // The final text may be a touch shorter or longer than what we tracked; trust our own count.
    const rest = w.slice(Math.min(this.committed, w.length)).join(" ");
    this.reset();
    return { ...applyCorrections(rest), hadCommits: had };
  }

  /** Words already acted on / still being spoken, for display. */
  view(): { done: string; tail: string } {
    return { done: this.words.slice(0, this.committed).join(" "), tail: this.words.slice(this.committed).join(" ") };
  }

  /** Index (exclusive) up to which words are trustworthy. */
  private stableEnd(now: number): number {
    if (now - this.changedAt >= this.cfg.settleMs * 2) return this.words.length;
    let i = 0;
    while (i < this.words.length && this.counts[i] >= this.cfg.stableUpdates) i++;
    return i;
  }

  poll({ now, silentMs, llm }: PollInput): PollOutput {
    if (this.committed >= this.words.length) return { preview: "" };
    const stableEnd = this.stableEnd(now);

    // 1) a finished clause followed by more speech → run it now
    const j = this.findBoundary(stableEnd);
    if (j > 0) {
      const head = applyCorrections(this.words.slice(this.committed, j).join(" "));
      this.committed = j + 1; // skip the joiner word
      this.commits++;
      return head.cancelled || !head.text ? { preview: "" } : { commit: head.text, preview: "" };
    }

    // 2) a pause → run everything said so far
    const pending = applyCorrections(this.words.slice(this.committed).join(" "));
    const idle = now - this.changedAt;
    if (pending.cancelled) {
      if (idle < this.cfg.settleMs * 2) return { preview: "" };
      this.committed = this.words.length;
      return { cancelled: true, preview: "" };
    }
    const need = this.pauseNeeded(pending.text, llm);
    // The recognizer's text lags the audio by a few hundred ms, so a quiet mic does NOT mean the last words
    // have arrived. The pause is therefore always measured on the transcript; the mic can only veto it
    // (still hearing voice → keep waiting), never shorten it.
    const voiceNow = silentMs !== null && silentMs < this.cfg.voiceHoldMs;
    const quiet = idle >= (need ?? Infinity) && !voiceNow;
    if (need !== null && (quiet || idle >= need + this.cfg.vadGraceMs)) {
      this.committed = this.words.length;
      this.commits++;
      return { commit: pending.text, preview: "" };
    }

    const preview = applyCorrections(this.words.slice(this.committed, stableEnd).join(" ")).text;
    const out: PollOutput = { preview };
    if (llm && idle >= this.cfg.speculateMs && now - this.specAt >= this.cfg.speculateGapMs && pending.text !== this.specText && wordsOf(pending.text).length >= 3) {
      const r = parse(pending.text);
      if (!r.ok || !r.confident) {
        this.specText = pending.text;
        this.specAt = now;
        out.speculate = pending.text;
      }
    }
    return out;
  }

  /** How long a pause must last before `text` is treated as finished; null = never (wait for the recognizer). */
  private pauseNeeded(text: string, llm: boolean): number | null {
    const ws = wordsOf(text);
    if (!ws.length) return null;
    const last = bare(ws[ws.length - 1]);
    // "…are sending c": a lone letter is a word still being recognised ("a" and "i" are real words)
    if (DANGLING.has(last) || (last.length === 1 && /[a-z]/.test(last) && last !== "a" && last !== "i")) return this.cfg.danglingMs;
    const r = parse(text);
    if (r.ok) {
      // "connect server" is grammatical but unfinished: people pause to think before the second shape
      if (r.commands.some((c) => c.type === "connect" && c.chain.length < 2)) return this.cfg.incompleteMs;
      if (r.commands.some((c) => c.type === "create" && c.labels.length === 0 && !c.implicitLabel && c.shape !== "arrow" && c.shape !== "line"))
        return this.cfg.openCreateMs;
      // a name on its own ("server") is only understood by the narration rules, not the command grammar
      if (ws.length <= 2 && !parseRules(text).ok) return this.cfg.bareMs;
      return r.confident || !llm ? this.cfg.completeMs : this.cfg.llmMs;
    }
    // A lone unparseable word ("and", "server") is noise or half a sentence: let the recognizer's own end-of-speech decide.
    if (ws.length < 2) return null;
    return llm ? this.cfg.unparsedMs : null;
  }

  /**
   * Finds "<complete command> and|then <more words>" inside the stable pending words
   * and returns the index of the joiner, or 0.
   */
  private findBoundary(stableEnd: number): number {
    for (let j = stableEnd - 1; j > this.committed; j--) {
      if (!JOINERS.has(bare(this.words[j]))) continue;
      if (j + 1 >= this.words.length) continue; // nothing after the joiner yet
      const head = applyCorrections(this.words.slice(this.committed, j).join(" "));
      if (head.cancelled || !head.text) continue;
      const hp = parse(head.text);
      if (!hp.ok || !hp.confident) continue;
      // the joiner must really start a new clause, not join two items ("a login and a signup box")
      const whole = splitClauses(normalize(this.words.slice(this.committed).join(" ")));
      if (whole.length > splitClauses(normalize(head.text)).length) return j;
    }
    return 0;
  }
}
