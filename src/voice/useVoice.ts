import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicLevel } from "../audio/micLevel";
import { loadMessages, saveMessages, toHistory, type Message } from "../chat/conversation";
import { execute, type ClarifyOption, type ExecOutcome, type ResumeState } from "../commands/execute";
import { trace } from "../core/trace";
import type { SessionStore } from "../core/session";
import { askIntentStream, intentStatus, toCommands } from "../llm/client";
import type { Ref } from "../nlu/types";
import { resolveColor } from "../scene/draft";
import type { HandleRegistry } from "../scene/handles";
import { OnDeviceSpeech, type SpeechStatus } from "../speech/onDevice";
import { lowSignal } from "../speech/signal";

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

/** One finished exchange, for the history list and the debug report. */
export interface HistoryEntry {
  id: number;
  at: number;
  said: string;
  result: string;
  ok: boolean;
  dsl?: string;
}

let seq = 1;

/**
 * Speech and typing in, the assistant's answer out. Everything the speaker says goes to the language model together
 * with the last few turns of the conversation and the current canvas; its commands are run as they stream in, and its
 * `say` lines appear in the chat. There is no local interpretation of what was said.
 */
export function useVoice(
  api: ExcalidrawImperativeAPI | null,
  handles: React.MutableRefObject<HandleRegistry>,
  /** Canvas summary kept up to date on every scene change (App.onChange). */
  canvasSummary: React.MutableRefObject<string[]>,
  session: SessionStore,
) {
  const [model, setModel] = useState<ModelState>({ status: "loading", label: "Checking on-device speech" });
  const [interim, setInterim] = useState("");
  const micLevel = useMemo(() => new MicLevel(), []);
  const [mode, setMode] = useState<Mode>("idle");
  const [heard, setHeard] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [messages, setMessages] = useState<Message[]>(loadMessages);
  const [helpOpen, setHelpOpen] = useState(false);
  const [meeting, setMeetingState] = useState(() => localStorage.getItem("vc.meeting") === "1");
  const meetingRef = useRef(meeting);
  meetingRef.current = meeting;
  const [calls, setCalls] = useState(0);
  const recent = useRef<string[]>([]);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  useEffect(() => saveMessages(messages), [messages]);

  const notify = useCallback((tone: Toast["tone"], text: string, undoable = false) => {
    setToast({ id: seq++, tone, text, undoable });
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

  /** Puts a finished outcome on the canvas. */
  const apply = useCallback(
    (outcome: ExecOutcome, quiet = false) => {
      if (!api) return;
      setPending(null);
      switch (outcome.status) {
        case "error":
          if (!quiet) notify("error", outcome.message);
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
          if (outcome.files) api.addFiles(outcome.files as never);
          if (outcome.elements) {
            session.patch({ drewAt: Date.now() });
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
          if (!quiet) notify("ok", outcome.messages.join(" · "), !!outcome.elements);
        }
      }
    },
    [api, handles, notify, pressUndo, session],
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

  /** Continues a command that was waiting for an answer (a choice between two boxes, or a confirmation). */
  const resume = useCallback(
    (r: ResumeState) => {
      const outcome = evaluate(r);
      if (outcome) apply(outcome);
    },
    [apply, evaluate],
  );

  // ───────────── the assistant (server /api/intent → language model) ─────────────
  const [llmModel, setLlmModel] = useState<string | null>(null);
  const refreshAi = useCallback(() => void intentStatus().then((st) => setLlmModel(st?.configured ? st.model : null)), []);
  useEffect(refreshAi, [refreshAi]);
  const [inFlight, setInFlight] = useState(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const current = useRef<AbortController | null>(null);

  const patchMessage = useCallback((id: number, p: Partial<Message>) => setMessages((list) => list.map((m) => (m.id === id ? { ...m, ...p } : m))), []);

  /** Everything said or typed comes through here: one request to the model, answered in commands and say lines. */
  const ask = useCallback(
    (raw: string, via: "voice" | "text") => {
      const text = raw.trim();
      if (!text) return;
      setHeard(text);
      trace.add(via === "text" ? "typed" : "final", { text });
      const now = Date.now();
      const botId = seq++;
      const history = toHistory(messagesRef.current);
      setMessages((list) => [...list, { id: seq++, at: now, role: "user", text, via, status: "done" }, { id: botId, at: now, role: "assistant", text: "", status: "working" }]);
      setInFlight((n) => n + 1);
      setCalls((n) => n + 1);

      const job = async () => {
        const ctl = new AbortController();
        current.current = ctl;
        const results: string[] = [];
        const issues: string[] = [];
        const says: string[] = [];
        const rawLines: string[] = [];
        const dslLines: string[] = [];
        let blocked = false;
        try {
          trace.add("route", { tool: "model", text, history: history.length });
          const res = await askIntentStream(
            { text, canvas: canvasSummary.current, history, mode: meetingRef.current ? "meeting" : "assistant" },
            {
              onCommand: (c, dsl) => {
                if (blocked) return;
                if (dsl) {
                  rawLines.push(dsl);
                  dslLines.push(dsl);
                }
                const commands = toCommands([c]);
                if (!commands.length) return;
                const outcome = evaluate({ commands, overrides: new Map(), confirmed: false });
                if (!outcome) return;
                apply(outcome, true);
                if (outcome.status === "done") results.push(...outcome.messages);
                else if (outcome.status === "error") {
                  issues.push(outcome.message);
                  notify("error", outcome.message);
                } else {
                  blocked = true; // it needs an answer from the speaker first
                  ctl.abort();
                }
                patchMessage(botId, { results: [...results], issues: [...issues], dsl: dslLines.join("\n") });
              },
              onSay: (t) => {
                says.push(t);
                rawLines.push(`say ${JSON.stringify(t)}`);
                patchMessage(botId, { text: says.join("\n\n") });
              },
            },
            ctl.signal,
          );
          trace.add("llm", { text, ...(res.ok ? { model: res.model, ms: res.ms } : { error: res.error }), dsl: dslLines.join("\n"), say: says.length, ran: results.length });
          const failed = !res.ok && !blocked && res.code !== "aborted";
          if (failed && res.code === "not_configured") setLlmModel(null);
          patchMessage(botId, {
            status: failed ? "error" : "done",
            ...(failed ? { error: friendlyLlmError(res.error) } : {}),
            text: says.join("\n\n"),
            results,
            issues,
            dsl: dslLines.join("\n"),
            raw: rawLines.join("\n"),
          });
          if (results.length && !issues.length) notify("ok", results.join(" · "), true);
        } finally {
          if (current.current === ctl) current.current = null;
          setInFlight((n) => n - 1);
        }
      };
      chain.current = chain.current.then(job, job);
    },
    [apply, canvasSummary, evaluate, notify, patchMessage],
  );

  const handleText = useCallback((text: string) => ask(text, "text"), [ask]);
  const stop = useCallback(() => current.current?.abort(), []);
  const newConversation = useCallback(() => {
    current.current?.abort();
    setMessages([]);
    setPending(null);
  }, []);

  const confirm = useCallback(
    (yes: boolean) => {
      const p = pendingRef.current;
      if (!p || p.kind !== "confirm") return;
      if (yes) resume({ ...p.resume, confirmed: true });
      else {
        setPending(null);
        notify("info", "Cancelled");
      }
    },
    [notify, resume],
  );

  const pick = useCallback(
    (handle: number) => {
      const p = pendingRef.current;
      if (p?.kind !== "clarify") return;
      const overrides = new Map(p.resume.overrides);
      overrides.set(p.ref, [handle]);
      resume({ ...p.resume, overrides });
    },
    [resume],
  );

  const cancelPending = useCallback(() => setPending(null), []);

  // ───────────── speech (browser on-device recognition) ─────────────

  const [handsFree, setHandsFreeState] = useState(false);
  const handsFreeRef = useRef(false);
  const pttWanted = useRef(false);
  const askRef = useRef(ask);
  askRef.current = ask;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const apiRef = useRef(api);
  apiRef.current = api;
  const [hearing, setHearing] = useState(false);

  const speech = useMemo(
    () =>
      new OnDeviceSpeech({
        onStatus: (s) => setModel(toModelState(s)),
        onInterim: (t) => {
          trace.add("interim", { text: t });
          setInterim(t);
          setHearing(!!t);
        },
        // The browser calls the sentence finished (a pause): it goes to the assistant as it is.
        onUtterance: (t, confidence) => {
          setInterim("");
          setHearing(false);
          // Not worth a request: the recogniser was unsure what it heard (a cough, a bump, a breath), or it is nothing but a stray sound.
          const dropped = lowSignal(t, confidence);
          if (dropped) {
            trace.add("final", { text: t, dropped, confidence });
            return;
          }
          askRef.current(t, "voice");
        },
        onSpeechStart: () => setHearing(true),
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
    setHearing(false);
    if (!text.trim()) {
      notify("info", "I didn't hear anything.");
      return;
    }
    ask(text, "voice");
  }, [ask, micLevel, notify, speech]);

  const setHandsFree = useCallback(
    async (on: boolean) => {
      if (on === handsFreeRef.current) return;
      if (!on) {
        speech.stopContinuous();
        micLevel.stop();
        handsFreeRef.current = false;
        session.patch({ handsFree: false });
        trace.add("mic", { alwaysListen: false });
        setHandsFreeState(false);
        setHearing(false);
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
      session.patch({ handsFree: true });
      trace.add("mic", { alwaysListen: true });
      setHandsFreeState(true);
      void micLevel.start();
      notify("info", "Always listening. Just speak.");
    },
    [micLevel, notify, session, speech],
  );

  /** Meeting mode: the app listens to people talking to each other and only keeps the diagram in step. Implies always-listen. */
  const setMeeting = useCallback(
    (on: boolean) => {
      localStorage.setItem("vc.meeting", on ? "1" : "0");
      setMeetingState(on);
      trace.add("mic", { meeting: on });
      if (on && !handsFreeRef.current) void setHandsFree(true);
    },
    [setHandsFree],
  );

  const toggleListening = useCallback(() => {
    if (handsFreeRef.current) void setHandsFree(false);
    else if (speech.listening) void stopListening();
    else void startListening();
  }, [setHandsFree, speech, startListening, stopListening]);

  // The history list and the debug report read finished exchanges.
  const history = useMemo<HistoryEntry[]>(() => {
    const out: HistoryEntry[] = [];
    messages.forEach((m, i) => {
      if (m.role !== "assistant" || m.status === "working") return;
      const said = messages[i - 1]?.role === "user" ? messages[i - 1].text : "";
      const result = [m.error, ...(m.results ?? []), ...(m.issues ?? []), m.text].filter(Boolean).join(" · ") || "No action";
      out.push({ id: m.id, at: m.at, said, result, ok: m.status !== "error" && !(m.issues?.length), ...(m.dsl ? { dsl: m.dsl } : {}) });
    });
    return out.slice(-50);
  }, [messages]);

  return {
    busy: inFlight > 0,
    llmModel,
    refreshAi,
    handsFree,
    meeting,
    setMeeting,
    hfPhase: (inFlight > 0 ? "processing" : hearing ? "hearing" : "waiting") as "waiting" | "hearing" | "processing",
    setHandsFree,
    model,
    mode,
    heard,
    interim,
    messages,
    calls,
    pending,
    toast,
    history,
    helpOpen,
    setHelpOpen,
    micLevel,
    handleText,
    stop,
    newConversation,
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

/** The service's own error, trimmed to something a person can act on. */
function friendlyLlmError(error: string): string {
  return error.length > 240 ? `${error.slice(0, 240)}…` : error;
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
