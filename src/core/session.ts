// The little shared state the debug report reads: is the mic always on, and when did we last draw.
export interface SessionState {
  /** "Always listen": the mic is open and every finished sentence goes to the assistant. */
  handsFree: boolean;
  /** When the canvas was last changed by the assistant (ms since epoch), or null. */
  drewAt: number | null;
}

export const initialSession = (): SessionState => ({ handsFree: false, drewAt: null });

export class SessionStore {
  private state = initialSession();
  get(): SessionState {
    return this.state;
  }
  patch(p: Partial<SessionState>) {
    this.state = { ...this.state, ...p };
  }
}
