import { useEffect, useRef, useState } from "react";
import type { ModelState, Mode, Pending, Toast } from "../voice/useVoice";
import { AlertIcon, CheckIcon, CloseIcon, MicIcon, SendIcon, ShieldIcon, SpinnerIcon } from "./icons";

interface Props {
  mode: Mode;
  model: ModelState;
  heard: string;
  interim: string;
  /** Words already acted on (solid) and words still being spoken (faded). */
  live: { done: string; tail: string };
  /** What the words so far would do, before it is committed. */
  preview: { text: string; ghost: boolean; busy?: boolean } | null;
  thinking: boolean;
  llmModel: string | null;
  pending: Pending | null;
  toast: Toast | null;
  levelSource: { level: number };
  handsFree: boolean;
  hfPhase: "waiting" | "hearing" | "processing";
  onToggleHandsFree: () => void;
  /** Meeting mode: listen to people talking to each other and only draw what they decide. */
  meeting: boolean;
  onToggleMeeting: () => void;
  onToggleMic: () => void;
  onSubmitText: (text: string) => void;
  /** The chat panel has its own text box, so the dock keeps only the mic and status. */
  hideInput?: boolean;
  onConfirm: (yes: boolean) => void;
  onPick: (handle: number) => void;
  onCancelPending: () => void;
  onUndo: () => void;
  onDismissToast: () => void;
}

const BAR_COUNT = 14;

export function VoiceDock(p: Props) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-hide toasts
  useEffect(() => {
    if (!p.toast) return;
    const t = window.setTimeout(p.onDismissToast, p.toast.tone === "error" ? 7000 : 4500);
    return () => window.clearTimeout(t);
  }, [p.toast, p.onDismissToast]);

  const hf = p.handsFree;
  const busy = p.thinking || p.mode === "transcribing" || (hf && p.hfPhase === "processing");
  const hearing = p.mode === "listening" || (hf && p.hfPhase === "hearing");
  const status = p.thinking
    ? { label: "Understanding…", cls: "is-thinking" }
    : hf && p.hfPhase === "hearing"
      ? { label: "Hearing you…", cls: "is-listening" }
      : hf && p.hfPhase === "processing"
        ? { label: "Understanding…", cls: "is-thinking" }
        : hf
          ? { label: "Always listening", cls: "is-always" }
          : p.mode === "listening"
      ? { label: "Listening", cls: "is-listening" }
      : p.mode === "transcribing"
        ? { label: "Understanding…", cls: "is-thinking" }
        : p.model.status === "loading"
          ? { label: p.model.label, cls: "" }
          : p.model.status === "error"
            ? { label: "Voice unavailable", cls: "is-error" }
            : { label: "Ready", cls: "" };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    p.onSubmitText(text);
    setText("");
  };

  return (
    <div className="vc-dock-wrap">
      {p.toast && !p.pending && (
        <div className={`vc-toast tone-${p.toast.tone}`} role="status" key={p.toast.id}>
          {p.toast.tone === "ok" ? <CheckIcon /> : p.toast.tone === "error" ? <AlertIcon /> : null}
          <span>{p.toast.text}</span>
          {p.toast.undoable && (
            <button type="button" className="vc-toast-btn" onClick={p.onUndo}>
              Undo
            </button>
          )}
          <button type="button" className="vc-toast-x" aria-label="Dismiss" onClick={p.onDismissToast}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {p.pending && (
        <div className="vc-island vc-pending" role="dialog" aria-label={p.pending.question}>
          <div className="vc-pending-head">
            <span className={`vc-pending-icon ${p.pending.kind}`}>{p.pending.kind === "confirm" ? <AlertIcon size={18} /> : "?"}</span>
            <div>
              <div className="vc-pending-title">{p.pending.question}</div>
              <div className="vc-pending-sub">
                {p.pending.kind === "confirm" ? "Say “yes” or “cancel”. You can still undo afterwards." : "Say a number or click one."}
              </div>
            </div>
          </div>
          <div className="vc-pending-actions">
            {p.pending.kind === "clarify" &&
              p.pending.options.map((o) => (
                <button type="button" key={o.handle} className="vc-chip" onClick={() => p.onPick(o.handle)}>
                  <span className="vc-chip-num">{o.handle}</span>
                  {o.title}
                </button>
              ))}
            {p.pending.kind === "confirm" && (
              <button type="button" className="vc-btn danger" onClick={() => p.onConfirm(true)}>
                Delete everything
              </button>
            )}
            <button type="button" className="vc-btn ghost" onClick={p.pending.kind === "confirm" ? () => p.onConfirm(false) : p.onCancelPending}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="vc-island vc-dock">
        <button
          type="button"
          className={`vc-mic ${hearing ? "is-listening" : hf ? "is-always" : ""}`}
          onClick={p.onToggleMic}
          disabled={(!hf && p.mode === "transcribing") || p.model.status === "error"}
          aria-label={hf ? "Turn off always-on listening" : p.mode === "listening" ? "Stop listening" : "Start listening"}
          aria-pressed={hf || p.mode === "listening"}
          title={hf ? "Click to stop always-on listening" : "Click, or hold M, to talk"}
        >
          {busy ? <SpinnerIcon /> : <MicIcon />}
        </button>

        <div className="vc-dock-main">
          <div className={`vc-status ${status.cls}`} title={p.model.status === "error" ? p.model.message : undefined}>
            {status.label}
          </div>
          {(p.mode === "idle" && !hf) || (hf && p.hfPhase === "waiting") ? (
            p.hideInput ? (
              <div className="vc-heard is-idle">{p.heard ? `Last: “${p.heard}”` : hf ? "Just speak. Type in the chat if you prefer." : "Hold M or click the mic. You can also type in the chat."}</div>
            ) : (
            <form onSubmit={submit} className="vc-input-row">
              <input
                ref={inputRef}
                className="vc-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={p.heard ? `Last: “${p.heard}”` : hf ? "Just speak, or type a command" : "Type or say a command, e.g. “add a blue box called login”"}
                aria-label="Command"
                spellCheck={false}
              />
              {text && (
                <button type="submit" className="vc-send" aria-label="Run command">
                  <SendIcon />
                </button>
              )}
            </form>
            )
          ) : (
            <div className={`vc-heard ${p.interim ? "is-live" : ""}`}>
              {p.live.done || p.live.tail ? (
                <>
                  {p.live.done && <span className="vc-done">{p.live.done}</span>} <span className="vc-tail">{p.live.tail}</span>
                </>
              ) : (
                p.interim || (busy ? "Finishing…" : hf ? "Go ahead… I’ll act when you pause." : "Speak now. Release M or click the mic to finish.")
              )}
            </div>
          )}
          {p.preview && (
            <div className="vc-preview" aria-live="polite">
              <span className="vc-preview-tag">{p.preview.busy ? "AI" : p.preview.ghost ? "Preview" : "Will do"}</span>
              {p.preview.text}
            </div>
          )}
        </div>

        {hearing || hf ? <LevelBars source={p.levelSource} active={hearing} /> : <div className="vc-hint">Hold <kbd>M</kbd></div>}

        <button
          type="button"
          role="switch"
          aria-checked={hf}
          className={`vc-switch ${hf ? "on" : ""}`}
          onClick={p.onToggleHandsFree}
          title="Keep the mic on and run commands as soon as you pause"
        >
          <span className="vc-switch-track" aria-hidden="true">
            <span className="vc-switch-thumb" />
          </span>
          Always listen
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={p.meeting}
          className={`vc-switch ${p.meeting ? "on" : ""}`}
          onClick={p.onToggleMeeting}
          title="For meetings: the AI listens to people talking to each other and only draws the design they agree on. It stays silent unless you say its name (canvas)."
        >
          <span className="vc-switch-track" aria-hidden="true">
            <span className="vc-switch-thumb" />
          </span>
          Meeting
        </button>
      </div>

      <div className="vc-privacy">
        <ShieldIcon />
        {p.llmModel
          ? `Speech stays on this device. Sentences the built-in rules don’t understand are sent as text to ${p.llmModel}.`
          : "Speech is processed on this device. Nothing is uploaded."}
      </div>
    </div>
  );
}

function LevelBars({ source, active }: { source: { level: number }; active: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array(BAR_COUNT).fill(0.1));
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (t - last > 60) {
        last = t;
        setLevels((prev) => [...prev.slice(1), Math.max(0.08, source.level)]);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [source]);
  return (
    <div className={`vc-bars ${active ? "" : "is-idle"}`} aria-hidden="true">
      {levels.map((l, i) => (
        <span key={i} style={{ height: `${Math.round(6 + l * 26)}px` }} />
      ))}
    </div>
  );
}
