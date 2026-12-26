import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicLevel } from "../audio/micLevel";
import { execute, type ClarifyOption, type ExecOutcome, type ResumeState } from "../commands/execute";
import { labelScore } from "../commands/resolve";
import { normalize } from "../nlu/normalize";
import { parseFast } from "../nlu/fast";
import type { Command, Ref } from "../nlu/types";
import { askIntent, askIntentStream, intentStatus, toCommands, warmIntent } from "../llm/client";
import type { IntentResponse, LlmCommand } from "../llm/types";
import { resolveColor } from "../scene/draft";
import { HandleRegistry } from "../scene/handles";
import { compileDsl } from "../dsl/dsl";
import { OnDeviceSpeech, type SpeechStatus } from "../speech/onDevice";
import { ghostsFor, isGhost } from "./ghost";
import { applyCorrections, Segmenter } from "./incremental";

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
  /** What the language model wrote (or what you typed after "/"), in the DSL. */
  dsl?: string;
}

const YES = /^(?:yes|yeah|yep|yup|sure|do it|confirm|ok|okay|go ahead|correct)$/;
const NO = /^(?:no|nope|cancel|stop|never mind|nevermind|forget it|don't)$/;

let seq = 1;

/** What the pending (not yet executed) words would do, shown before they are committed. */
export interface Preview {
  text: string;
  /** New shapes are drawn faded on the canvas. */
  ghost: boolean;
  /** Still waiting for the language model to work out what the words mean. */
  busy?: boolean;
}

/** After a drawing action, bare names ("server") are taken as boxes for this long. */
const ACTIVE_MS = 45_000;

const specKey = (text: string, canvas: string[]) => `${text}\n${canvas.join("\n")}`;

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
  const [live, setLive] = useState({ done: "", tail: "" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const recent = useRef<string[]>([]);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const notify = useCallback((tone: Toast["tone"], text: string, undoable = false) => {
    setToast({ id: seq++, tone, text, undoable });
  }, []);

  const log = useCallback((said: string, result: string, ok: boolean, dsl?: string) => {
    setHistory((h) => [...h, { id: seq++, said, result, ok, ...(dsl ? { dsl } : {}) }].slice(-50));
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

  /** When something was last drawn (see `drawingActive`). Declared here because apply runs before the rest of the hook body. */
  const lastDrewAtRef = useRef(0);
  const apply = useCallback(
    (outcome: ExecOutcome, said: string, via?: string, opts: { quietSuccess?: boolean; dsl?: string } = {}) => {
      if (!api) return;
      clearGhostRef.current();
      setPreview(null);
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
            lastDrewAtRef.current = Date.now();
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
          if (!opts.quietSuccess) log(said, via ? `${text} (${via})` : text, true, opts.dsl);
        }
      }
    },
    [api, handles, log, notify, pressUndo],
  );

  // ───────────── ghost preview (faded shapes that are never saved or undoable) ─────────────
  const ghostIds = useRef<Set<string>>(new Set());
  const setGhost = useCallback(
    (list: ReturnType<typeof ghostsFor>) => {
      if (!api) return;
      if (!list && !ghostIds.current.size) return;
      const real = api.getSceneElementsIncludingDeleted().filter((e) => !isGhost(e));
      ghostIds.current = new Set(list?.map((e) => e.id));
      api.updateScene({ elements: list ? [...real, ...list] : real, captureUpdate: CaptureUpdateAction.NEVER });
    },
    [api],
  );
  const clearGhostRef = useRef<() => void>(() => {});
  clearGhostRef.current = () => setGhost(null);

  const evaluate = useCallback(
    (resume: ResumeState): ExecOutcome | null => {
      if (!api) return null;
      const appState = api.getAppState();
      return execute(
        {
          elements: api.getSceneElementsIncludingDeleted().filter((e) => !isGhost(e)),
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
  /** Language-model calls running right now (a ref, so the real-time loop sees it without waiting for a render). */
  const llmInFlight = useRef(0);
  const apiForLlm = useRef(api);
  apiForLlm.current = api;

  /** Shows the language model's reading of the pending words: null = still working, undefined = failed. */
  const specPreviewRef = useRef<(text: string, commands: LlmCommand[] | null | undefined) => void>(() => {});

  // How many language-model calls this session made, and how many were thrown away (speculation that no longer applied).
  const [llmStats, setLlmStats] = useState({ calls: 0, speculative: 0, cancelled: 0 });
  const bump = useCallback((k: "calls" | "speculative" | "cancelled") => setLlmStats((s) => ({ ...s, [k]: s[k] + 1 })), []);

  /** A language-model request started while the user is still finishing the sentence. */
  const specRef = useRef<{ key: string; text: string; ctl: AbortController; promise: Promise<IntentResponse> } | null>(null);
  /** Drops the speculative request (the words changed). */
  const cancelSpec = useCallback(() => {
    if (!specRef.current) return;
    specRef.current.ctl.abort();
    specRef.current = null;
    bump("cancelled");
  }, [bump]);

  /** Labels on the canvas, so naming something that exists doesn't draw it twice. */
  const existingLabels = useCallback((): Set<string> => {
    const out = new Set<string>();
    for (const e of api?.getSceneElements() ?? []) {
      if (e.type !== "text" || isGhost(e)) continue;
      const t = String((e as unknown as { originalText?: string; text?: string }).originalText ?? (e as unknown as { text?: string }).text ?? "").trim();
      if (t) out.add(t);
    }
    return out;
  }, [api]);
  /** A lone word ("server") only draws while the user has been drawing lately; otherwise the language model judges whether it's chatter. */
  const drawingActive = () => Date.now() - lastDrewAtRef.current < ACTIVE_MS;

  const startSpeculation = useCallback((text: string) => {
    if (!llmReady.current || !apiForLlm.current) return;
    const canvas = canvasSummary.current;
    const key = specKey(text, canvas);
    if (specRef.current?.key === key) return;
    cancelSpec();
    bump("calls");
    bump("speculative");
    const ctl = new AbortController();
    const promise = askIntent(text, canvas, ctl.signal);
    const spec = { key, text, ctl, promise };
    specRef.current = spec;
    specPreviewRef.current(text, null); // "understanding…"
    void promise.then((res) => {
      if (specRef.current !== spec || ctl.signal.aborted) return; // words changed or already used
      specPreviewRef.current(text, res.ok ? res.commands : undefined);
    });
  }, [bump, cancelSpec, canvasSummary]);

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

      // "/ A -> B label=x": typed DSL runs directly, without speech rules or the language model.
      if (said.startsWith("/")) {
        const src = said.slice(1).trim();
        const { commands, errors } = compileDsl(src);
        if (errors.length || !commands.length) {
          const msg = errors.length ? `DSL line ${errors[0].line}: ${errors[0].message}` : "Nothing to run.";
          notify("error", msg);
          log(said, msg, false, src);
          return;
        }
        const outcome = evaluate({ commands: toCommands(commands), overrides: new Map(), confirmed: false });
        if (outcome) apply(outcome, said, "DSL", { dsl: src });
        return;
      }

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
      const parsed = parseFast(said, existingLabels(), { bare: drawingActive() });
      if (parsed.ok && parsed.alreadyThere) {
        const msg = `“${parsed.alreadyThere.join("”, “")}” ${parsed.alreadyThere.length > 1 ? "are" : "is"} already on the canvas`;
        notify("info", msg);
        log(said, msg, true);
        return;
      }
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
      const canvas = canvasSummary.current;
      const key = specKey(said, canvas);
      setThinking((t) => t + 1);
      llmInFlight.current++;

      const fallBack = (error?: string) => {
        if (ruleOutcome) return apply(ruleOutcome, said);
        if (opts.quiet && error) {
          // A failing AI service is not "background chatter": say so, otherwise good sentences vanish silently.
          const msg = friendlyLlmError(error);
          notify("error", msg);
          log(said, msg, false);
          return;
        }
        if (opts.quiet) return notUnderstood("");
        if (!error) return notUnderstood(`I didn't find a drawing instruction in “${said}”.`);
        setPending(null);
        notify("error", error);
        log(said, error, false);
      };
      const onResponse = (res: IntentResponse) => {
        if (res.ok) {
          const commands = toCommands(res.commands);
          if (commands.length) {
            const outcome = evaluate({ commands, overrides: new Map(), confirmed: false });
            if (outcome) apply(outcome, said, `via ${res.model}, ${res.ms} ms`, { dsl: res.dsl });
            return;
          }
          return fallBack();
        }
        if (res.code === "not_configured") {
          llmReady.current = false;
          setLlmModel(null);
        }
        fallBack(res.error);
      };

      void (async () => {
        try {
          // A speculative request for these exact words may already be done (or nearly).
          const spec = specRef.current;
          specRef.current = null;
          if (spec && spec.key === key && !spec.ctl.signal.aborted) {
            const res = await spec.promise;
            if (!spec.ctl.signal.aborted) return onResponse(res);
          } else if (spec) {
            spec.ctl.abort();
            bump("cancelled");
          }

          // Otherwise stream: each command runs the moment the model has written it.
          bump("calls");
          const ctl = new AbortController();
          const done: string[] = [];
          const dslLines: string[] = [];
          let blocked = false;
          const res = await askIntentStream(
            said,
            canvas,
            (c, dsl) => {
              if (blocked) return;
              if (dsl && dslLines[dslLines.length - 1] !== dsl) dslLines.push(dsl);
              const commands = toCommands([c]);
              if (!commands.length) return;
              const outcome = evaluate({ commands, overrides: new Map(), confirmed: false });
              if (!outcome) return;
              apply(outcome, said, undefined, { quietSuccess: true });
              if (outcome.status === "done") done.push(...outcome.messages);
              else {
                blocked = true; // a question or error: stop running the rest
                ctl.abort();
              }
            },
            ctl.signal,
          );
          if (done.length) {
            const text = done.join(" · ");
            notify("ok", text, true);
            log(said, res.ok ? `${text} (via ${res.model}, ${res.ms} ms)` : text, true, dslLines.join("\n"));
            return;
          }
          if (blocked) return;
          if (res.ok) return fallBack();
          if (res.code === "not_configured") {
            llmReady.current = false;
            setLlmModel(null);
          }
          fallBack(res.error);
        } finally {
          llmInFlight.current--;
          setThinking((t) => t - 1);
        }
      })();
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

  // Watches the live transcript and decides what can be acted on before the browser calls it final.
  const seg = useMemo(() => new Segmenter(), []);
  const previewKey = useRef("");
  const endLiveRef = useRef<() => void>(() => {});

  const speech = useMemo(
    () =>
      new OnDeviceSpeech({
        onStatus: (s) => setModel(toModelState(s)),
        onInterim: (t) => {
          setInterim(t);
          seg.update(t, performance.now());
          const v = seg.view();
          setLive((prev) => (prev.done === v.done && prev.tail === v.tail ? prev : v));
          // only the words not yet acted on count as "still talking"
          if (handsFreeRef.current) setHfPhase(v.tail ? "hearing" : "waiting");
        },
        onUtterance: (t) => {
          // The browser finally calls the utterance finished: run only what we haven't already run.
          const fin = seg.finalize(t);
          setInterim("");
          setHfPhase("waiting");
          endLiveRef.current();
          if (fin.cancelled) notifyRef.current("info", "Dropped that");
          else if (isUsableTranscript(fin.text)) handleTextRef.current(fin.text, { quiet: true });
        },
        onSpeechStart: () => {
          if (handsFreeRef.current) setHfPhase("hearing");
        },
        onError: (m) => notifyRef.current("error", m),
        // Bias recognition towards labels already on the canvas ("login", "dashboard"…)
        extraPhrases: () => {
          const els = apiRef.current?.getSceneElements() ?? [];
          const labels = els
            .filter((e) => e.type === "text" && !isGhost(e))
            .map((e) => String((e as unknown as { originalText?: string; text?: string }).originalText ?? (e as unknown as { text?: string }).text ?? "").trim())
            .filter(Boolean);
          return [...new Set(labels)];
        },
      }),
    [seg],
  );

  const endLive = useCallback(() => {
    setLive({ done: "", tail: "" });
    setPreview(null);
    previewKey.current = "";
    setGhost(null);
  }, [setGhost]);
  endLiveRef.current = endLive;

  const hidePreview = useCallback(() => {
    setGhost(null);
    setPreview(null);
  }, [setGhost]);

  /** Dry-runs commands against the canvas and shows the result (faded shapes + a description). */
  const renderPreview = useCallback(
    (commands: Command[]) => {
      if (!api) return;
      const outcome = evaluate({ commands, overrides: new Map(), confirmed: false });
      if (!outcome || outcome.status !== "done" || !outcome.messages.length) return hidePreview();
      const ghosts = outcome.elements
        ? ghostsFor(
            api.getSceneElementsIncludingDeleted().filter((e) => !isGhost(e)),
            outcome.elements,
          )
        : null;
      setGhost(ghosts);
      setPreview({ text: outcome.messages.join(" · "), ghost: !!ghosts });
    },
    [api, evaluate, hidePreview, setGhost],
  );

  /** Shows what the words spoken so far would do, without doing it (rules only; the model's reading arrives via specPreviewRef). */
  const showPreview = useCallback(
    (text: string) => {
      if (text === previewKey.current) return;
      previewKey.current = text;
      if (!api || !text || pendingRef.current) return hidePreview();
      const parsed = parseFast(text, existingLabels(), { bare: drawingActive() });
      if (!parsed.ok || parsed.alreadyThere) return hidePreview();
      renderPreview(parsed.commands);
    },
    [api, existingLabels, hidePreview, renderPreview],
  );

  specPreviewRef.current = (text, commands) => {
    if (pendingRef.current) return;
    previewKey.current = text; // the tick must not replace it while these words are pending
    if (commands === null) {
      setGhost(null);
      setPreview({ text: "Working out what you mean…", ghost: false, busy: true });
    } else if (!commands) hidePreview();
    else {
      const cmds = toCommands(commands);
      if (cmds.length) renderPreview(cmds);
      else hidePreview();
    }
  };

  // Once the language model has answered (or failed), nothing is pending any more: drop its preview.
  useEffect(() => {
    if (thinking === 0 && !seg.view().tail) {
      setPreview(null);
      clearGhostRef.current();
      previewKey.current = "";
    }
  }, [thinking, seg]);

  // Warm the language-model connection once, the first time the user starts talking.
  const warmed = useRef(false);
  const warm = useCallback(() => {
    if (warmed.current || !llmReady.current) return;
    warmed.current = true;
    warmIntent();
  }, []);

  // ───────────── the real-time loop: runs while the mic is open ─────────────
  useEffect(() => {
    if (!(handsFree || mode === "listening")) return;
    const id = window.setInterval(() => {
      const now = performance.now();
      // a speculative request is only useful while the words it was made for are still the pending ones
      const spec = specRef.current;
      if (spec && applyCorrections(seg.view().tail).text !== spec.text) cancelSpec();
      const out = seg.poll({ now, silentMs: micLevel.silentFor(now), llm: llmReady.current });
      if (out.cancelled) {
        endLive();
        notifyRef.current("info", "Dropped that");
      } else if (out.commit) {
        // When the language model is already working on these words, keep its preview up until the result lands.
        if (specRef.current) setLive({ done: "", tail: "" });
        else endLive();
        if (isUsableTranscript(out.commit)) handleTextRef.current(out.commit, { quiet: handsFreeRef.current });
      } else {
        // Between the commit and the model's answer nothing is "pending" any more, but its preview should stay up.
        if (out.preview || !llmInFlight.current) showPreview(out.preview);
        if (out.speculate) startSpeculation(out.speculate);
      }
      const v = seg.view();
      setLive((prev) => (prev.done === v.done && prev.tail === v.tail ? prev : v));
      if (handsFreeRef.current) setHfPhase(v.tail ? "hearing" : "waiting");
    }, 80);
    return () => window.clearInterval(id);
  }, [handsFree, mode, seg, micLevel, endLive, showPreview, startSpeculation, cancelSpec]);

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
    seg.reset();
    warm();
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
  }, [micLevel, mode, notify, seg, speech, warm]);

  const stopListening = useCallback(async () => {
    pttWanted.current = false;
    if (handsFreeRef.current || !speech.listening) return;
    micLevel.stop();
    setMode("transcribing");
    const text = await speech.endUtterance();
    // Anything already run mid-sentence (pauses, clauses) is not run again.
    const fin = seg.finalize(text);
    setMode("idle");
    setInterim("");
    endLive();
    if (fin.cancelled) {
      notify("info", "Dropped that");
      return;
    }
    if (!isUsableTranscript(fin.text)) {
      if (!fin.hadCommits) notify("info", "I didn't hear anything.");
      return;
    }
    handleText(fin.text);
  }, [endLive, handleText, micLevel, notify, seg, speech]);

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
        seg.reset();
        endLive();
        notify("info", "Stopped listening. Hold M or click the mic to talk.");
        return;
      }
      setMode("idle");
      seg.reset();
      warm();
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
    [endLive, micLevel, notify, seg, speech, warm],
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
    live,
    preview,
    llmStats,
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

/** Short, honest wording for the service failures people actually hit. */
function friendlyLlmError(error: string): string {
  if (/503|UNAVAILABLE|high demand|overloaded|429|RESOURCE_EXHAUSTED/i.test(error)) return "The AI model is busy right now. Please say that again in a moment.";
  if (/didn't answer|timeout/i.test(error)) return "The AI model took too long. Please say that again.";
  return error;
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
