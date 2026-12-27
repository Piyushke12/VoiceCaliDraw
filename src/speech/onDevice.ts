// Speech-to-text with the browser's on-device engine (Web Speech API with
// processLocally = true). Audio never leaves the device: if on-device
// recognition isn't available we refuse rather than fall back to a cloud engine.

const LANG = "en-US";

/** Words the commands use, given a boost so the recogniser prefers them. */
const VOCABULARY = [
  "add", "draw", "create", "write", "connect", "link", "move", "delete", "remove", "rename", "label",
  "make", "select", "deselect", "undo", "redo", "zoom to fit", "help", "stop listening",
  "box", "rectangle", "square", "circle", "ellipse", "diamond", "text", "note", "arrow", "line",
  "called", "labeled", "to the right of", "to the left of", "above", "below", "next to",
  "red", "green", "blue", "yellow", "orange", "purple", "pink", "gray", "black", "dashed", "dotted",
  "bigger", "smaller", "it", "them", "everything",
];

export type SpeechStatus =
  | { status: "checking" }
  | { status: "unsupported"; message: string }
  | { status: "needs-install" }
  | { status: "installing" }
  | { status: "ready" }
  | { status: "error"; message: string };

/* Minimal typings: these APIs are newer than TypeScript's DOM lib. */
interface SRResultList {
  length: number;
  [i: number]: { isFinal: boolean; length: number; [j: number]: { transcript: string; confidence?: number } };
}
interface SRInstance extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally: boolean;
  phrases: unknown[];
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: SRResultList }) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
}
interface SRCtor {
  new (): SRInstance;
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (o: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
}
type PhraseCtor = new (phrase: string, boost?: number) => unknown;

const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor; SpeechRecognitionPhrase?: PhraseCtor };
const SR: SRCtor | undefined = w.SpeechRecognition;

export interface SpeechCallbacks {
  onStatus: (s: SpeechStatus) => void;
  /** Words recognised so far in the current utterance (updates while speaking). */
  onInterim: (text: string) => void;
  /** One finished utterance in always-listen mode, with the recogniser's confidence (0-1) when it gives one. */
  onUtterance: (text: string, confidence?: number) => void;
  onSpeechStart: () => void;
  onError: (message: string) => void;
  /** Extra phrases to bias towards, e.g. labels currently on the canvas. */
  extraPhrases: () => string[];
}

export class OnDeviceSpeech {
  status: SpeechStatus = { status: "checking" };
  private rec: SRInstance | null = null;
  private mode: "ptt" | "continuous" | null = null;
  private finals: string[] = [];
  private interim = "";
  private endWaiter: (() => void) | null = null;
  private restartTimer: number | undefined;

  constructor(private cb: SpeechCallbacks) {}

  private set(s: SpeechStatus) {
    this.status = s;
    this.cb.onStatus(s);
  }

  get listening() {
    return this.mode !== null;
  }

  /** Checks whether on-device recognition is ready, installable, or unsupported. */
  async check(): Promise<SpeechStatus> {
    if (!SR || !SR.available) {
      this.set({ status: "unsupported", message: "This browser can't recognise speech on-device. Use Chrome, or type commands." });
      return this.status;
    }
    try {
      const a = await SR.available({ langs: [LANG], processLocally: true });
      if (a === "available") this.set({ status: "ready" });
      else if (a === "downloadable") this.set({ status: "needs-install" });
      else if (a === "downloading") this.set({ status: "installing" });
      else this.set({ status: "unsupported", message: "On-device speech recognition isn't available in this browser. Use Chrome, or type commands." });
    } catch (e) {
      this.set({ status: "error", message: String((e as Error).message ?? e) });
    }
    return this.status;
  }

  /** Installs the English language pack (one-time, managed by the browser). Must run from a user gesture. */
  async ensureReady(): Promise<boolean> {
    if (this.status.status === "checking") await this.check();
    if (this.status.status === "ready") return true;
    if (this.status.status !== "needs-install" && this.status.status !== "installing") return false;
    this.set({ status: "installing" });
    try {
      const ok = await SR!.install!({ langs: [LANG], processLocally: true });
      if (!ok) {
        this.set({ status: "error", message: "The browser couldn't install the on-device speech pack." });
        return false;
      }
      this.set({ status: "ready" });
      return true;
    } catch (e) {
      this.set({ status: "error", message: `Couldn't install the on-device speech pack: ${String((e as Error).message ?? e)}` });
      return false;
    }
  }

  private create(continuous: boolean): SRInstance {
    const rec = new SR!();
    rec.lang = LANG;
    rec.processLocally = true;
    rec.continuous = continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    const Phrase = w.SpeechRecognitionPhrase;
    if (Phrase) {
      try {
        const extra = this.cb.extraPhrases().filter((p) => p.length > 1 && p.length < 60).slice(0, 100);
        rec.phrases = [...VOCABULARY.map((p) => new Phrase(p, 2)), ...extra.map((p) => new Phrase(p, 3))];
      } catch {
        /* biasing is optional */
      }
    }
    rec.onspeechstart = () => this.cb.onSpeechStart();
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0]?.transcript?.trim() ?? "";
        if (!text) continue;
        if (r.isFinal) {
          if (this.mode === "continuous") this.cb.onUtterance(text, r[0]?.confidence);
          else this.finals.push(text);
        } else {
          interim += (interim ? " " : "") + text;
        }
      }
      this.interim = interim;
      this.cb.onInterim([...(this.mode === "ptt" ? this.finals : []), interim].filter(Boolean).join(" "));
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.cb.onError("Microphone access was blocked. Allow it in the address bar, or type a command.");
        this.mode = null;
      } else if (e.error === "language-not-supported") {
        this.set({ status: "unsupported", message: "On-device speech recognition isn't available for English here." });
        this.mode = null;
      } else {
        this.cb.onError(`Speech recognition error: ${e.error}`);
      }
    };
    rec.onend = () => {
      this.endWaiter?.();
      this.endWaiter = null;
      // Browsers end continuous sessions after long silences; keep always-listen alive.
      if (this.mode === "continuous" && this.rec === rec) {
        window.clearTimeout(this.restartTimer);
        this.restartTimer = window.setTimeout(() => {
          if (this.mode === "continuous" && this.rec === rec) {
            try {
              rec.start();
            } catch {
              /* already started */
            }
          }
        }, 150);
      }
    };
    return rec;
  }

  /** Push-to-talk: start capturing one utterance. */
  async startUtterance(): Promise<boolean> {
    if (this.mode) return false;
    if (!(await this.ensureReady())) return false;
    this.finals = [];
    this.interim = "";
    this.mode = "ptt";
    this.rec = this.create(true);
    this.rec.start();
    return true;
  }

  /** Push-to-talk: stop and return everything recognised. */
  async endUtterance(): Promise<string> {
    if (this.mode !== "ptt" || !this.rec) return "";
    const rec = this.rec;
    const ended = new Promise<void>((resolve) => {
      this.endWaiter = resolve;
      window.setTimeout(resolve, 2500); // safety net
    });
    rec.stop();
    await ended;
    this.mode = null;
    this.rec = null;
    const text = [...this.finals, this.finals.length ? "" : this.interim].filter(Boolean).join(" ").trim();
    this.finals = [];
    this.interim = "";
    return text;
  }

  /** Always-listen: every finished utterance is delivered through onUtterance. */
  async startContinuous(): Promise<boolean> {
    if (this.mode === "continuous") return true;
    if (this.mode === "ptt") await this.endUtterance();
    if (!(await this.ensureReady())) return false;
    this.mode = "continuous";
    this.rec = this.create(true);
    this.rec.start();
    return true;
  }

  stopContinuous() {
    if (this.mode !== "continuous") return;
    this.mode = null;
    window.clearTimeout(this.restartTimer);
    const rec = this.rec;
    this.rec = null;
    rec?.abort();
  }
}
