import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicLevel } from "../audio/micLevel";
import { execute, type ClarifyOption, type ExecOutcome, type ResumeState } from "../commands/execute";
import { labelScore } from "../commands/resolve";
import { normalize } from "../nlu/normalize";
import { parse } from "../nlu/parse";
import type { Ref } from "../nlu/types";
import { askIntent, intentStatus, toCommands } from "../llm/client";
import { resolveColor } from "../scene/draft";
import { HandleRegistry } from "../scene/handles";
import { OnDeviceSpeech, type SpeechStatus } from "../speech/onDevice";

export type Mode = "idle" | "listening" | "transcribing";

export type Pending =
  | { kind: "clarify"; question: string; options: ClarifyOption[]; ref: Ref; resume: ResumeState }
  | { kind: "confirm"; question: string; resume: ResumeState };

export interface Toast {
  id: number;
  tone: "ok" | "error" | "info";
  text: string;
  undoable: boolean;
}

export interface HistoryEntry {
  id: number;
  said: string;
  result: string;
  ok: boolean;
}

const YES = /^(?:yes|yeah|yep|yup|sure|do it|confirm|ok|okay|go ahead|correct)$/;
const NO = /^(?:no|nope|cancel|stop|never mind|nevermind|forget it|don't)$/;

let seq = 1;

export function useVoice(
  api: ExcalidrawImperativeAPI | null,
  handles: React.MutableRefObject<HandleRegistry>,
  /** Canvas summary kept up to date on every scene change (App.onChange). */
  canvasSummary: React.MutableRefObject<string[]>,
) {
  const [model, setModel] = useState<ModelState>({ status: "loading", label: "Checking on-device speech" });
  const [interim, setInterim] = useState("");
  const micLevel = useMemo(() => new MicLevel(), []);
  const [mode, setMode] = useState<Mode>("idle");
  const [heard, setHeard] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const recent = useRef<string[]>([]);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const notify = useCallback((tone: Toast["tone"], text: string, undoable = false) => {
    setToast({ id: seq++, tone, text, undoable });
  }, []);

  const log = useCallback((said: string, result: string, ok: boolean) => {
    setHistory((h) => [...h, { id: seq++, said, result, ok }].slice(-50));
  }, []);

  const pressUndo = useCallback((kind: "undo" | "redo", times = 1) => {
    for (let i = 0; i < times; i++) {
      const btn = document.querySelector<HTMLButtonElement>(`.excalidraw [data-testid="button-${kind}"]`);
      if (btn && !btn.disabled) btn.click();
      else
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: kind === "undo" ? "z" : "y", ctrlKey: true, metaKey: /Mac/.test(navigator.platform), bubbles: true }),
        );
    }
  }, []);

  const apply = useCallback(
    (outcome: ExecOutcome, said: string, via?: string) => {
      if (!api) return;
      setPending(null);
      switch (outcome.status) {
        case "error":
          notify("error", outcome.message);
          log(said, outcome.message, false);
          return;
        case "clarify":
          setPending({ kind: "clarify", question: outcome.question, options: outcome.options, ref: outcome.ref, resume: outcome.resume });
          return;
        case "confirm":
          setPending({ kind: "confirm", question: outcome.question, resume: outcome.resume });
          return;
        case "done": {
          handles.current = outcome.handles;
          recent.current = outcome.recent;
          const selectedElementIds = outcome.selection ? Object.fromEntries(outcome.selection.map((id) => [id, true as const])) : undefined;
          if (outcome.elements) {
            api.updateScene({
              elements: outcome.elements,
              appState: selectedElementIds ? { selectedElementIds } : undefined,
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            });
          } else if (selectedElementIds) {
            api.updateScene({ appState: { selectedElementIds }, captureUpdate: CaptureUpdateAction.EVENTUALLY });
          }
          for (const a of outcome.actions) {
            if (a.type === "undo" || a.type === "redo") pressUndo(a.type, a.times);
            else if (a.type === "zoomToFit") api.scrollToContent(undefined, { fitToViewport: true, animate: true, viewportZoomFactor: 0.8 });
            else if (a.type === "help") setHelpOpen(true);
            else if (a.type === "canvas") {
              const bg = a.background ? resolveColor(a.background, "fill") : undefined;
              const next: Record<string, unknown> = {};
              if (bg) next.viewBackgroundColor = bg === "transparent" ? "#ffffff" : bg;
              if (a.grid !== undefined) next.gridModeEnabled = a.grid;
              if (a.theme) next.theme = a.theme;
              api.updateScene({ appState: next as never, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
            }
          }
          if (outcome.focus.length) scrollIntoViewIfNeeded(api, outcome.focus);
          const text = outcome.messages.join(" · ");
          notify("ok", text, !!outcome.elements);
          log(said, via ? `${text} (${via})` : text, true);
        }
      }
    },
    [api, handles, log, notify, pressUndo],
  );

  const evaluate = useCallback(
    (resume: ResumeState): ExecOutcome | null => {
      if (!api) return null;
      const appState = api.getAppState();
      return execute(
        {
          elements: api.getSceneElementsIncludingDeleted(),
          handles: handles.current,
          selected: Object.keys(appState.selectedElementIds).filter((id) => appState.selectedElementIds[id]),
          recent: recent.current,
          viewCenter: {
            x: -appState.scrollX + appState.width / 2 / appState.zoom.value,
            y: -appState.scrollY + appState.height / 2 / appState.zoom.value,
          },
        },
        resume,
      );
    },
    [api, handles],
  );

  const run = useCallback(
    (resume: ResumeState, said: string) => {
      const outcome = evaluate(resume);
      if (outcome) apply(outcome, said);
    },
    [apply, evaluate],
  );

  // ───────────── language-model fallback (server /api/intent → Gemini) ─────────────
  const llmReady = useRef(false);
  const [llmModel, setLlmModel] = useState<string | null>(null);
  useEffect(() => {
    void intentStatus().then((st) => {
      llmReady.current = !!st?.configured;
      setLlmModel(st?.configured ? st.model : null);
    });
  }, []);
  const [thinking, setThinking] = useState(0);
  const apiForLlm = useRef(api);
  apiForLlm.current = api;

  const chooseOption = useCallback(
    (p: Extract<Pending, { kind: "clarify" }>, handle: number, said: string) => {
      const overrides = new Map(p.resume.overrides);
      overrides.set(p.ref, [handle]);
      run({ ...p.resume, overrides }, said);
    },
    [run],
  );

  const setHandsFreeRef = useRef<(on: boolean) => void>(() => {});

  /** Entry point for both speech and typed commands. `quiet` = came from always-on listening. */
  const handleText = useCallback(
    (raw: string, opts: { quiet?: boolean } = {}) => {
      const said = raw.trim();
      if (!said) return;
      setHeard(said);
      const n = normalize(said);
      const p = pendingRef.current;

      if (/^(?:stop|pause|turn off|end) (?:listening|the mic|mic|microphone|voice(?: control)?)$/.test(n)) {
        setHandsFreeRef.current(false);
        return;
      }
      if (/^(?:start|resume|turn on) (?:listening|the mic|mic|microphone|voice(?: control)?)$/.test(n)) {
        setHandsFreeRef.current(true);
        return;
      }

      if (p?.kind === "confirm") {
        if (YES.test(n)) return run({ ...p.resume, confirmed: true }, said);
        if (NO.test(n)) {
          setPending(null);
          notify("info", "Cancelled");
          return;
        }
      }
      if (p?.kind === "clarify") {
        if (NO.test(n)) {
          setPending(null);
          notify("info", "Cancelled");
          return;
        }
        const num = n.match(/^(?:(?:box|number|shape|the|item) )*(\d+)$/);
        let choice = num ? p.options.find((o) => o.handle === Number(num[1])) : undefined;
        if (!choice) {
          const best = p.options.map((o) => ({ o, s: labelScore(n, o.title) })).sort((a, b) => b.s - a.s)[0];
          if (best && best.s >= 0.75) choice = best.o;
        }
        if (choice) return chooseOption(p, choice.handle, said);
      }

      const notUnderstood = (reason: string) => {
        // In always-on mode, background talk is expected: say so quietly and keep the pending question.
        if (opts.quiet) {
          notify("info", `Ignored “${said}” (not a command)`);
          log(said, "Not a command, ignored", false);
          return;
        }
        setPending(null);
        notify("error", `${reason} Say “help” to see examples.`);
        log(said, reason, false);
      };

      // 1) Rules: instant, and enough for clear commands.
      const parsed = parse(said);
      let ruleOutcome: ExecOutcome | null = null;
      if (parsed.ok) {
        ruleOutcome = evaluate({ commands: parsed.commands, overrides: new Map(), confirmed: false });
        if (!ruleOutcome) return;
        // Use the rules' result unless they were guessing (or failed) and the language model can do better.
        if (!llmReady.current || (parsed.confident && ruleOutcome.status !== "error")) return apply(ruleOutcome, said);
      } else if (!llmReady.current) {
        return notUnderstood(parsed.reason);
      }

      // 2) Rules couldn't handle it: ask the language model, then run its commands through the same executor.
      if (!apiForLlm.current) return;
      setThinking((t) => t + 1);
      void askIntent(said, canvasSummary.current).then((res) => {
        setThinking((t) => t - 1);
        if (res.ok) {
          const commands = toCommands(res.commands);
          if (commands.length) {
            const outcome = evaluate({ commands, overrides: new Map(), confirmed: false });
            if (outcome) apply(outcome, said, `via ${res.model}, ${res.ms} ms`);
            return;
          }
          if (ruleOutcome) return apply(ruleOutcome, said);
          return notUnderstood(`I didn't find a drawing instruction in “${said}”.`);
        }
        if (res.code === "not_configured") {
          llmReady.current = false;
          setLlmModel(null);
        }
        if (ruleOutcome) return apply(ruleOutcome, said);
        if (opts.quiet) return notUnderstood("");
        setPending(null);
        notify("error", res.error);
        log(said, res.error, false);
      });
    },
    [evaluate, apply, notify, log, chooseOption, canvasSummary],
  );

  const confirm = useCallback(
    (yes: boolean) => {
      const p = pendingRef.current;
      if (!p || p.kind !== "confirm") return;
      if (yes) run({ ...p.resume, confirmed: true }, "yes");
      else {
        setPending(null);
        notify("info", "Cancelled");
      }
    },
    [notify, run],
  );

  const pick = useCallback(
    (handle: number) => {
      const p = pendingRef.current;
      if (p?.kind === "clarify") chooseOption(p, handle, String(handle));
    },
    [chooseOption],
  );

  const cancelPending = useCallback(() => setPending(null), []);

  // ───────────── speech (browser on-device recognition) ─────────────

  const [handsFree, setHandsFreeState] = useState(false);
  const [hfPhase, setHfPhase] = useState<"waiting" | "hearing" | "processing">("waiting");
  const handsFreeRef = useRef(false);
  const pttWanted = useRef(false);
  const handleTextRef = useRef(handleText);
  handleTextRef.current = handleText;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const apiRef = useRef(api);
  apiRef.current = api;

  const speech = useMemo(
    () =>
      new OnDeviceSpeech({
        onStatus: (s) => setModel(toModelState(s)),
        onInterim: (t) => {
          setInterim(t);
          if (handsFreeRef.current && t) setHfPhase("hearing");
        },
        onUtterance: (t) => {
          setInterim("");
          setHfPhase("waiting");
          if (isUsableTranscript(t)) handleTextRef.current(t, { quiet: true });
        },
        onSpeechStart: () => {
          if (handsFreeRef.current) setHfPhase("hearing");
        },
        onError: (m) => notifyRef.current("error", m),
        // Bias recognition towards labels already on the canvas ("login", "dashboard"…)
        extraPhrases: () => {
          const els = apiRef.current?.getSceneElements() ?? [];
          const labels = els
            .filter((e) => e.type === "text")
            .map((e) => String((e as unknown as { originalText?: string; text?: string }).originalText ?? (e as unknown as { text?: string }).text ?? "").trim())
            .filter(Boolean);
          return [...new Set(labels)];
        },
      }),
    [],
  );

  useEffect(() => {
    void speech.check().then((s) => {
      if (s.status === "unsupported") notifyRef.current("info", s.message);
    });
    return () => {
      speech.stopContinuous();
      micLevel.stop();
    };
  }, [speech, micLevel]);

  const startListening = useCallback(async () => {
    if (handsFreeRef.current || speech.listening || mode === "transcribing") return;
    pttWanted.current = true;
    setInterim("");
    setMode("listening");
    const ok = await speech.startUtterance();
    if (!ok) {
      setMode("idle");
      pttWanted.current = false;
      const s = speech.status;
      notify("error", s.status === "unsupported" || s.status === "error" ? s.message : "Couldn't start on-device speech recognition.");
      return;
    }
    if (!pttWanted.current) {
      // Released before the recogniser was ready
      await speech.endUtterance();
      setMode("idle");
      return;
    }
    void micLevel.start();
  }, [micLevel, mode, notify, speech]);

  const stopListening = useCallback(async () => {
    pttWanted.current = false;
    if (handsFreeRef.current || !speech.listening) return;
    micLevel.stop();
    setMode("transcribing");
    const text = await speech.endUtterance();
    setMode("idle");
    setInterim("");
    if (!isUsableTranscript(text)) {
      notify("info", "I didn't hear anything.");
      return;
    }
    handleText(text);
  }, [handleText, micLevel, notify, speech]);

  const setHandsFree = useCallback(
    async (on: boolean) => {
      if (on === handsFreeRef.current) return;
      if (!on) {
        speech.stopContinuous();
        micLevel.stop();
        handsFreeRef.current = false;
        setHandsFreeState(false);
        setHfPhase("waiting");
        setInterim("");
        notify("info", "Stopped listening. Hold M or click the mic to talk.");
        return;
      }
      setMode("idle");
      const ok = await speech.startContinuous();
      if (!ok) {
        const s = speech.status;
        notify("error", s.status === "unsupported" || s.status === "error" ? s.message : "Couldn't start on-device speech recognition.");
        return;
      }
      handsFreeRef.current = true;
      setHandsFreeState(true);
      setHfPhase("waiting");
      void micLevel.start();
      notify("info", "Always listening. Just speak; say “stop listening” to turn it off.");
    },
    [micLevel, notify, speech],
  );
  setHandsFreeRef.current = (on) => void setHandsFree(on);

  const toggleListening = useCallback(() => {
    if (handsFreeRef.current) void setHandsFree(false);
    else if (speech.listening) void stopListening();
    else void startListening();
  }, [setHandsFree, speech, startListening, stopListening]);

  return {
    thinking: thinking > 0,
    llmModel,
    handsFree,
    hfPhase,
    setHandsFree,
    model,
    mode,
    heard,
    interim,
    pending,
    toast,
    history,
    helpOpen,
    setHelpOpen,
    micLevel,
    handleText,
    startListening,
    stopListening,
    toggleListening,
    confirm,
    pick,
    cancelPending,
    dismissToast: () => setToast(null),
    undo: () => pressUndo("undo"),
  };
}

export type ModelState =
  | { status: "loading"; label: string }
  | { status: "ready" }
  | { status: "error"; message: string };

function toModelState(s: SpeechStatus): ModelState {
  switch (s.status) {
    case "checking":
      return { status: "loading", label: "Checking on-device speech" };
    case "installing":
      return { status: "loading", label: "Installing on-device speech (one time)" };
    case "needs-install":
    case "ready":
      return { status: "ready" };
    default:
      return { status: "error", message: s.message };
  }
}

/** Filters out empty results and noise-only transcripts. */
function isUsableTranscript(text: string): boolean {
  const t = text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (t.length < 2 && !/^\d$/.test(t)) return false;
  return !/^(?:um+|uh+|hmm+|mm+|ah+)$/.test(t);
}

function scrollIntoViewIfNeeded(api: ExcalidrawImperativeAPI, ids: string[]) {
  const a = api.getAppState();
  const els = api.getSceneElements().filter((e) => ids.includes(e.id));
  if (!els.length) return;
  const z = a.zoom.value;
  const vx0 = -a.scrollX;
  const vy0 = -a.scrollY;
  const vx1 = vx0 + a.width / z;
  const vy1 = vy0 + a.height / z;
  const outside = els.some((e) => e.x < vx0 || e.y < vy0 || e.x + e.width > vx1 || e.y + e.height > vy1 - 120 / z);
  if (outside) api.scrollToContent(els, { animate: true, fitToViewport: false });
}
