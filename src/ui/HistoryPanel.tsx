import { useEffect, useRef } from "react";
import type { HistoryEntry } from "../voice/useVoice";
import { AlertIcon, CheckIcon, CloseIcon } from "./icons";

export function HistoryPanel({
  history,
  canvasSummary,
  aiModel,
  calls,
  onClose,
}: {
  history: HistoryEntry[];
  canvasSummary: string[];
  aiModel: string | null;
  calls: number;
  onClose: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [history.length]);

  return (
    <aside className="vc-island vc-history" aria-label="History">
      <div className="vc-history-head">
        <h2>Voice history</h2>
        <button type="button" className="vc-icon-btn" aria-label="Close history" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="vc-history-list" ref={listRef}>
        {history.length === 0 && <p className="vc-muted">What you say or type, and what the AI did, will appear here.</p>}
        {history.map((h, i) => (
          <div key={h.id} className={`vc-history-item ${i === history.length - 1 ? "is-latest" : ""}`}>
            <p className="said">“{h.said}”</p>
            <p className={`result ${h.ok ? "ok" : "fail"}`}>
              {h.ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
              {h.result}
            </p>
            {h.dsl && <pre className="dsl">{h.dsl}</pre>}
          </div>
        ))}
      </div>
      <details className="vc-ai-view">
        <summary>What the AI sees{aiModel ? ` (${aiModel})` : " (AI off)"}</summary>
        <pre>{canvasSummary.join("\n")}</pre>
      </details>
      {aiModel && <p className="vc-muted small">AI requests this session: {calls}</p>}
      <p className="vc-muted small">
        Each change is one undo step. Press <kbd>Ctrl</kbd> <kbd>Z</kbd>.
      </p>
    </aside>
  );
}
