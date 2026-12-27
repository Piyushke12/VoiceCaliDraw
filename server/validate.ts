// A check on what the model wrote, before anything touches the canvas. Deterministic, so it works for any model and any phrasing.
import type { LlmCommand } from "../src/llm/types";

/** The #numbers listed on the canvas the model was shown. */
export function canvasHandles(canvas: readonly string[]): Set<number> {
  const out = new Set<number>();
  for (const line of canvas) {
    const m = line.match(/^#(\d+)\b/);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

const refsOf = (c: LlmCommand): string[] => [...(c.targets ?? []), ...(c.from ?? []), ...(c.to ?? []), ...(c.relative_to ? [c.relative_to] : [])].map(String);

/** Handles a command mentions that are not on the canvas ("#99" when only #1–#8 exist). */
export function unknownHandles(c: LlmCommand, known: Set<number>): number[] {
  return [...new Set(refsOf(c).flatMap((r) => [...r.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))))].filter((n) => !known.has(n));
}

/** Keeps the commands that only refer to shapes that exist; says what it dropped. */
export function checkCommands(commands: LlmCommand[], canvas: readonly string[]): { commands: LlmCommand[]; dropped: string[] } {
  const known = canvasHandles(canvas);
  // shapes created earlier in the same answer are referred to by label, never by number, so numbers must be on the canvas
  const kept: LlmCommand[] = [];
  const dropped: string[] = [];
  for (const c of commands) {
    const bad = unknownHandles(c, known);
    if (bad.length) dropped.push(`${c.action} refers to ${bad.map((n) => `#${n}`).join(", ")}, which is not on the canvas`);
    else kept.push(c);
  }
  return { commands: kept, dropped };
}
