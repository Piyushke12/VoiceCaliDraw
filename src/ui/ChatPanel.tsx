import { Fragment, useEffect, useRef, useState } from "react";
import type { Message } from "../chat/conversation";
import { AlertIcon, CheckIcon, ChatIcon, CloseIcon, MicIcon, NewChatIcon, SendIcon, StopIcon } from "./icons";

interface Props {
  messages: Message[];
  busy: boolean;
  aiReady: boolean;
  onOpenKey: () => void;
  /** What you are saying right now (shown while the mic is open). */
  liveText: string;
  /** Sends a typed line to the assistant, exactly like speech. */
  onSubmit: (text: string) => void;
  onStop: () => void;
  onNewChat: () => void;
  onClose: () => void;
}

export function ChatPanel(p: Props) {
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  // Follow new text unless the reader scrolled up.
  const last = p.messages[p.messages.length - 1];
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [p.messages.length, last?.text, last?.status, last?.results?.length]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    p.onSubmit(t);
    setText("");
    stick.current = true;
  };

  return (
    <aside className="vc-chat" aria-label="Assistant">
      <header className="vc-chat-head">
        <div className="vc-chat-title">
          <ChatIcon /> <h2>Assistant</h2>
        </div>
        <div className="vc-chat-head-actions">
          <button type="button" className="vc-icon-btn" aria-label="New conversation" title="New conversation" onClick={p.onNewChat} disabled={!p.messages.length}>
            <NewChatIcon />
          </button>
          <button type="button" className="vc-icon-btn" aria-label="Close chat" title="Close" onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
      </header>

      <div
        className="vc-chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {!p.messages.length && <Empty aiReady={p.aiReady} onOpenKey={p.onOpenKey} />}
        {p.messages.map((m) => (
          <Bubble key={m.id} m={m} />
        ))}
      </div>

      {p.liveText && (
        <div className="vc-chat-live" aria-live="polite">
          <MicIcon size={14} /> <span>{p.liveText}</span>
        </div>
      )}

      <form
        className="vc-chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={inputRef}
          className="vc-chat-input"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Say or type what to draw, or ask about the design…"
          aria-label="Message"
          spellCheck
        />
        {p.busy ? (
          <button type="button" className="vc-chat-send stop" onClick={p.onStop} aria-label="Stop" title="Stop">
            <StopIcon />
          </button>
        ) : (
          <button type="submit" className="vc-chat-send" disabled={!text.trim()} aria-label="Send" title="Send (Enter)">
            <SendIcon />
          </button>
        )}
      </form>
      <p className="vc-chat-foot">Enter to send · Shift+Enter for a new line · the mic is below the canvas</p>
    </aside>
  );
}

function Empty({ aiReady, onOpenKey }: { aiReady: boolean; onOpenKey: () => void }) {
  return (
    <div className="vc-chat-empty">
      <h3>Talk it through</h3>
      {!aiReady && <p className="vc-chat-warn">
          The AI needs a key.
          <button type="button" onClick={onOpenKey}>
            Add your Gemini key
          </button>
        </p>}
      <p>Everything you say or type goes to the AI together with the last few messages and your canvas. It draws, or answers.</p>
      <ul>
        <li>“Add a queue between the backend and the worker.”</li>
        <li>“What’s the bottleneck here?”</li>
        <li>“Fix the layout.”</li>
      </ul>
    </div>
  );
}

function Bubble({ m }: { m: Message }) {
  if (m.role === "user") {
    return (
      <div className="vc-chat-row user">
        <div className="vc-chat-bubble user">
          {m.via === "voice" && <MicIcon size={12} />} {m.text}
        </div>
      </div>
    );
  }
  const nothing = m.status === "done" && !m.text && !m.results?.length && !m.issues?.length;
  return (
    <div className="vc-chat-row bot">
      {nothing ? (
        <p className="vc-muted small">No action</p>
      ) : (
        <div className="vc-chat-bubble bot">
          {m.text ? <Rich text={m.text} /> : m.status === "working" && !m.results?.length ? <span className="vc-dots" aria-label="Thinking"><i /><i /><i /></span> : null}
          {m.status === "working" && m.text && <span className="vc-caret" />}
          {m.results?.map((r, i) => (
            <p key={i} className="vc-chat-result ok">
              <CheckIcon size={13} /> <span>{r}</span>
            </p>
          ))}
          {m.issues?.map((r, i) => (
            <p key={i} className="vc-chat-result fail">
              <AlertIcon size={13} /> <span>{r}</span>
            </p>
          ))}
          {m.status === "error" && (
            <p className="vc-chat-result fail">
              <AlertIcon size={13} /> <span>{m.error}</span>
            </p>
          )}
          {m.dsl && (
            <details className="vc-chat-dsl">
              <summary>DSL</summary>
              <pre>{m.dsl}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** Tiny, safe formatter: paragraphs, "- " bullets, **bold** and `code`. */
function Rich({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l))) {
          const ordered = /^\s*\d+[.)]/.test(lines[0]);
          const Tag = ordered ? "ol" : "ul";
          return (
            <Tag key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ""))}</li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

function inline(s: string) {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part,
  );
}
