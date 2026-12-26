import { narrate } from "./narrate";
import { parse } from "./parse";
import type { ParseResult } from "./types";

/**
 * Everything that can be understood locally and instantly: command rules first, then plain narration
 * ("server", "there is a database", "client calls server"). `alreadyThere` is set when narration only names
 * things that already exist (nothing to draw).
 */
export function parseFast(input: string, existing?: ReadonlySet<string>, opts?: { bare?: boolean }): ParseResult & { alreadyThere?: string[] } {
  const rules = parse(input);
  if (rules.ok) return rules;
  const n = narrate(input, existing, opts);
  if (n) return { ok: true, commands: n.commands, confident: true, ...(n.alreadyThere ? { alreadyThere: n.alreadyThere } : {}) };
  return rules;
}
