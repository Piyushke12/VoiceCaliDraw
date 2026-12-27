// The conversation between the speaker and the assistant. Every request to the model carries the last few turns of it
// (what was said, and what the model answered), so "yes", "that one" and "fix it" mean something.

export interface Message {
  id: number;
  at: number;
  role: "user" | "assistant";
  /** User: what was said or typed. Assistant: what it said back (its `say` lines). */
  text: string;
  via?: "voice" | "text";
  status?: "working" | "done" | "error";
  error?: string;
  /** What the assistant's commands did, e.g. "Created 3 “Queue”". */
  results?: string[];
  /** Commands the app could not carry out, with the reason. */
  issues?: string[];
  /** The DSL the model wrote (shown in the chat under “DSL”). */
  dsl?: string;
  /** The model's answer exactly as written (commands and say lines), sent back to it as history. */
  raw?: string;
}

const KEY = "vc.conversation";
/** Turns (one user line or one assistant answer each) sent with every request. */
export const HISTORY_TURNS = 8;

export function loadMessages(): Message[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Message[];
    // A reply that was still being written when the page closed is not coming back.
    return list.filter((m) => m && (m.role === "user" || m.role === "assistant")).map((m) => (m.status === "working" ? { ...m, status: "error", error: "Interrupted." } : m));
  } catch {
    return [];
  }
}

export function saveMessages(list: readonly Message[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-60)));
  } catch {
    /* storage full or blocked: the conversation simply isn't remembered */
  }
}

/** The recent turns, in the shape the server wants. What the app could not carry out is added as a `#` note. */
export function toHistory(messages: readonly Message[], max = HISTORY_TURNS): Array<{ role: "user" | "assistant"; text: string }> {
  const done = messages.filter((m) => m.status !== "working");
  const turns = done.slice(-max).map((m) => {
    if (m.role === "user") return { role: "user" as const, text: m.text };
    const notes = (m.issues ?? []).map((i) => `# the app could not do this: ${i}`);
    return { role: "assistant" as const, text: [m.raw?.trim() || "none", ...notes].join("\n") };
  });
  while (turns.length && turns[0].role !== "user") turns.shift();
  return turns;
}
