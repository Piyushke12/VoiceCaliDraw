// Instant, local understanding of the way people narrate a diagram out loud:
//   "server"                               → a box called Server
//   "there is a server and a database"     → two boxes
//   "client and gateway call server"       → boxes (if missing) + arrows to Server
// Anything with extra meaning ("which is", "using", "inside", colours, "it"…) is NOT handled here and falls
// through to the language model, so these rules only fire when they can't be wrong about the structure.
import type { Command, Ref } from "./types";
import { prettyLabel } from "./parse";

const FILLER = /^(?:(?:so|and|then|also|now|okay|ok|alright|next|first|second|third|finally|well|um+|uh+)[ ,]+)+/;
const EXISTENTIAL = /^(?:(?:there(?:'s| is| are)|we(?:'ve| have)(?: got)?|i(?:'ve| have)(?: got)?|we need|i need|let's have|lets have|have)\s+)/;
const ARTICLE = /^(?:(?:a|an|the|another|one more|some)\s+)/;

/** Words that can't be part of a component name: function words, verbs, chatter, commands, numbers. */
const BAD = new Set(
  (
    "is are was were be been being am which that who whom what when where why how with without using uses use used has have had having for of in inside within into on onto at by as from to " +
    "it its this these those them they he she we i you my our your their not no yes yeah yep yup nope okay ok sure thanks thank please hello hi hey right well just really very also but or if so because " +
    "then there here do does did done can could would should will may might must let lets let's make add draw create delete remove move connect link join undo redo clear tidy select write rename resize " +
    "call called calls calling talk talks talking send sends sending sent connected connects reads read writes write depends depend requests request responds respond replies reply returns return query queries hits hit " +
    "like about think know mean maybe actually basically anyway gonna going want wants need needs wait stop start listening continue next previous left above below top bottom center middle all everything nothing something anything " +
    "more less some any one two three four five six seven eight nine ten zero first second third last other another and also the a an each every both either neither only still already again " +
    "box boxes rectangle rectangles square circle circles ellipse oval diamond diamonds arrow arrows line lines frame text label labels shape shapes thing things stuff component components " +
    "red blue green yellow orange purple pink teal gray grey black white dark light big small bigger smaller wide tall thick thin dashed dotted solid bold " +
    "replace replaces replaced replacing swap change changes changed rename renames edit edits update updates fix fixes put puts set sets turn turns show shows hide hides erase drop keep give take tell say said says get gets go goes see look check try find label name names relabel text write rewrite type retype correct instead " +
    "good bad nice great cool fine thing time day today yesterday tomorrow meeting weather problem issue question answer idea point sorry cancel hmm mm mhm huh ah oh eh interesting exactly absolutely definitely probably honestly literally obviously totally"
  ).split(/\s+/),
);

const CONNECT_VERB =
  /\s+(?:calls?|calling|talks? to|talking to|sends? (?:data |requests? |messages? )?to|sending (?:data |requests? |messages? )?to|connects? to|connecting to|(?:is|are) connected to|connected to|requests?|reads? from|writes? to|queries|hits|responds? to|replies to|returns? (?:data )?to)\s+/;

const ACRONYMS = new Set("db api ui ux sql jwt tls ssl http https cdn dns sdk orm cli cpu gpu ai ml id ip vpn s3 ec2 aws gcp rpc kms cek gek dek ssh ftp smtp tcp udp rest json xml html css url uri iam sso mfa ci cd qa".split(" "));

/** One noun phrase: 1–3 plain words, no function/command words. */
function noun(words: string[]): string | null {
  if (!words.length || words.length > 3) return null;
  if (words.some((w) => !/^[a-z][a-z0-9-]*$/.test(w) || BAD.has(w))) return null;
  return words.map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : prettyLabel(w))).join(" ");
}

/** "a server and a database, cache" → ["Server", "Database", "Cache"]; null if anything is not a plain name. */
function nounList(text: string, bare = false): string[] | null {
  const parts = text
    .split(/\s*,\s*|\s+and\s+|\s+then\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  const out: string[] = [];
  for (const part of parts) {
    const words = part.replace(ARTICLE, "").split(/\s+/);
    // Without "there is …" in front, only short names that don't look like verbs/adjectives ("running", "finished").
    if (bare && (words.length > 2 || words.some((w) => w.length < 2 || /(?:ing|ed)$/.test(w)))) return null;
    const n = noun(words);
    if (!n) return null;
    out.push(n);
  }
  return out;
}

const desc = (label: string): Ref => ({ kind: "desc", label });
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface Narration {
  commands: Command[];
  /** Everything named is already on the canvas and nothing new is asked for. */
  alreadyThere?: string[];
}

/**
 * @param existing labels already on the canvas, so repeating a name doesn't draw a second box.
 * @param opts.bare allow a lone name ("server") with nothing around it. The caller turns this off when the user
 *        hasn't been drawing lately, so a stray word in a meeting goes to the language model (which can ignore it).
 */
export function narrate(input: string, existing: ReadonlySet<string> = new Set(), opts: { bare?: boolean } = {}): Narration | null {
  let s = input
    .toLowerCase()
    .replace(/[.!?;:]+/g, " ")
    .replace(/[^a-z0-9', -]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(FILLER, "").trim();
  if (!s) return null;
  const have = new Set([...existing].map(key));
  const missing = (labels: string[]) => [...new Set(labels)].filter((l) => !have.has(key(l)));
  const make = (labels: string[]): Command[] => (labels.length ? [{ type: "create", shape: "rectangle", count: labels.length, labels, layout: "row" }] : []);

  // 1) connection: "A and B call C"
  const verb = s.match(CONNECT_VERB);
  if (verb && verb.index !== undefined) {
    const left = nounList(s.slice(0, verb.index).replace(EXISTENTIAL, ""));
    const right = nounList(s.slice(verb.index + verb[0].length));
    if (!left || !right) return null;
    const commands = [...make(missing([...left, ...right]))];
    for (const a of left) for (const b of right) if (key(a) !== key(b)) commands.push({ type: "connect", chain: [desc(a), desc(b)] });
    return commands.length ? { commands } : null;
  }

  // 2) "there is a server and a database"  /  bare "server"
  const body = s.replace(EXISTENTIAL, "");
  const isBare = body === s;
  if (isBare && opts.bare === false) return null;
  const labels = nounList(body, isBare);
  if (!labels) return null;
  // A lone word that overlaps a label already on the canvas without being it ("connection" vs "HTTP Connection")
  // is more likely a fragment of an edit than a new box: let the language model decide.
  if (isBare) {
    const used = new Set<string>();
    for (const e of existing) for (const w of e.toLowerCase().split(/[^a-z0-9]+/)) if (w.length > 2) used.add(w);
    for (const l of labels) if (!have.has(key(l)) && l.toLowerCase().split(" ").some((w) => used.has(w))) return null;
  }
  const fresh = missing(labels);
  if (!fresh.length) return { commands: [], alreadyThere: labels };
  return { commands: make(fresh) };
}
