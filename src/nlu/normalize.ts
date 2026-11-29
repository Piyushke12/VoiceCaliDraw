import { COLOR_WORDS, NUMBER_WORDS } from "./lexicon";

/** Words after which "one" means "an element" rather than the number 1. */
const ONE_IS_NOUN_AFTER = new Set([
  "the",
  "this",
  "that",
  "which",
  "last",
  "first",
  "new",
  "other",
  "another",
  "each",
  "every",
  "same",
  "next",
  "previous",
  "selected",
  "big",
  "small",
  "left",
  "right",
  "top",
  "bottom",
  ...Object.keys(COLOR_WORDS),
]);

const LEADING_FILLERS =
  /^(?:[\s,]*(?:please|ok|okay|um+|uh+|so|now|hey|alright|all right|and|can you|could you|would you|will you|i want you to|i'd like you to|i would like you to|let's|lets|go ahead and)\b)+/;
const TRAILING_FILLERS = /(?:\s*\b(?:please|for me|thanks|thank you|now)\s*)+$/;

/**
 * Lower-cases and cleans a transcript so the parser sees a predictable token
 * stream: punctuation becomes clause commas, number words become digits, and
 * fillers ("please", "can you") are dropped.
 */
export function normalize(input: string): string {
  let s = input
    .toLowerCase()
    .replace(/[“”"]/g, " ")
    .replace(/[‘’`]/g, "'")
    .replace(/[.;!?:]+/g, " , ")
    .replace(/,/g, " , ")
    .replace(/[-_/]/g, " ")
    .replace(/[^a-z0-9', ]/g, " ");

  s = s
    .replace(/\bcolour(s|ed)?\b/g, "color$1")
    .replace(/\bgrey\b/g, "gray")
    .replace(/\blabell(ed|ing)\b/g, "label$1")
    .replace(/\bnumber (to|too)\b/g, "number 2")
    .replace(/\bnumber for\b/g, "number 4")
    .replace(/\bnumber won\b/g, "number 1")
    .replace(/\bnumber ate\b/g, "number 8");

  const tokens = s.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "one" && i > 0 && ONE_IS_NOUN_AFTER.has(tokens[i - 1])) {
      out.push(t);
      continue;
    }
    if (t in NUMBER_WORDS) {
      const n = NUMBER_WORDS[t];
      // "twenty five" -> 25
      const next = tokens[i + 1];
      if (n >= 20 && n < 100 && next && next in NUMBER_WORDS && NUMBER_WORDS[next] < 10) {
        out.push(String(n + NUMBER_WORDS[next]));
        i++;
      } else {
        out.push(String(n));
      }
      continue;
    }
    out.push(t);
  }

  s = out.join(" ");
  s = s.replace(LEADING_FILLERS, "").replace(TRAILING_FILLERS, "");
  s = s.replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s+/g, " ");
  return s;
}
