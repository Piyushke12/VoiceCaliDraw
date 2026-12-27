// A flight recorder: the last few hundred things that happened (words heard, where each sentence was sent, what the
// models answered), with timestamps. "Copy session" exports it so a bug can be replayed exactly as it happened.
//
// Local only: nothing here is sent anywhere. It lives in memory and is cleared when the page reloads.

export interface TraceEvent {
  /** ms since epoch */
  t: number;
  kind: TraceKind;
  data?: Record<string, unknown>;
}

export type TraceKind =
  | "interim" // the recognizer's running transcript changed
  | "final" // the recognizer finished an utterance
  | "commit" // the turn manager decided a stretch of words was finished
  | "typed" // text typed or spoken push-to-talk, entering the router
  | "route" // where the router sent it
  | "llm" // drawing model answered
  | "chat" // chat request / answer
  | "proposal" // accept / dismiss
  | "hold" // words kept / expired
  | "mic" // always-listen on/off
  | "note";

const MAX = 900;

class Trace {
  private events: TraceEvent[] = [];
  add(kind: TraceKind, data?: Record<string, unknown>) {
    this.events.push({ t: Date.now(), kind, ...(data ? { data } : {}) });
    if (this.events.length > MAX) this.events.splice(0, this.events.length - MAX);
  }
  all(): readonly TraceEvent[] {
    return this.events;
  }
  clear() {
    this.events = [];
  }
}

export const trace = new Trace();
