import { useEffect, useState } from "react";
import { clearApiKey, getApiKey, looksLikeKey, maskKey, setApiKey } from "../llm/apiKey";
import { CloseIcon } from "./icons";

/** Where the user pastes their own Gemini key. It is stored in this browser only and used straight from this page. */
export function AiKeyDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const saved = getApiKey();
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const trimmed = value.trim();
  const odd = !!trimmed && !looksLikeKey(trimmed);

  const save = () => {
    if (!trimmed) return;
    setApiKey(trimmed);
    onChanged();
    onClose();
  };
  const remove = () => {
    clearApiKey();
    onChanged();
    onClose();
  };

  return (
    <div className="vc-modal-backdrop" onClick={onClose}>
      <div className="vc-island vc-keydlg" role="dialog" aria-modal="true" aria-labelledby="vc-key-title" onClick={(e) => e.stopPropagation()}>
        <div className="vc-help-head">
          <div>
            <h2 id="vc-key-title">AI key</h2>
            <p className="vc-muted">
              Voice Canvas asks Google’s Gemini to turn what you say into drawings. Paste your own key and it is used directly from this page.
              It is stored only in this browser (local storage) and sent to Google only. Get a free key at{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                aistudio.google.com/apikey
              </a>
              .
            </p>
          </div>
          <button type="button" className="vc-icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        {saved && (
          <p className="vc-keydlg-saved">
            A key is saved in this browser: <code>{maskKey(saved)}</code>
          </p>
        )}

        <label className="vc-keydlg-field">
          <span>{saved ? "Replace with a new key" : "Gemini API key"}</span>
          <div className="vc-keydlg-row">
            <input
              type={show ? "text" : "password"}
              value={value}
              placeholder="AIza…"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
            <button type="button" className="vc-btn ghost" onClick={() => setShow((s) => !s)}>
              {show ? "Hide" : "Show"}
            </button>
          </div>
        </label>
        {odd && <p className="vc-keydlg-warn">That doesn’t look like a Google AI Studio key (they start with “AIza”). You can still save it.</p>}

        <p className="vc-muted vc-keydlg-note">Anyone using this browser profile can read a saved key. On a shared computer, remove it when you are done.</p>

        <div className="vc-keydlg-actions">
          {saved && (
            <button type="button" className="vc-btn danger" onClick={remove}>
              Remove key
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="vc-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="vc-btn primary" disabled={!trimmed} onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
