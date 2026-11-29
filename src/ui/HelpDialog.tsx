import { useEffect } from "react";
import { CloseIcon } from "./icons";

const GROUPS: Array<{ title: string; examples: string[] }> = [
  { title: "Create", examples: ["add a box called login", "draw three circles in a row", "add a yellow diamond valid below box 2", "write hello world"] },
  { title: "Connect", examples: ["connect login to dashboard", "connect 1 to 2 to 3", "arrow from 4 to 5 labeled retry", "connect them"] },
  { title: "Edit & move", examples: ["rename box 4 to home", "move it to the right of error", "move client and gateway below each other", "make the diamond bigger"] },
  { title: "Excalidraw tools", examples: ["make DB a circle", "make all arrows curved", "use the code font, extra large", "dark blue background, sharp edges", "duplicate the server", "group client and gateway", "align 2, 3 and 4 to the top", "put server and DB in a frame called Backend", "dark mode"] },
  { title: "Layout", examples: ["tidy up", "put 2, 3 and 4 side by side", "inside client create a private key", "move the public key into DB"] },
  { title: "Style", examples: ["make error red", "make 2 and 3 green", "make box 3 dashed", "make all arrows thick"] },
  { title: "Select & delete", examples: ["select all boxes", "delete box 5", "delete everything", "deselect"] },
  { title: "History & view", examples: ["undo", "redo twice", "zoom to fit", "help"] },
];

export function HelpDialog({ onClose, onTry }: { onClose: () => void; onTry: (example: string) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="vc-modal-backdrop" onClick={onClose}>
      <div className="vc-island vc-help" role="dialog" aria-modal="true" aria-labelledby="vc-help-title" onClick={(e) => e.stopPropagation()}>
        <div className="vc-help-head">
          <div>
            <h2 id="vc-help-title">Voice commands</h2>
            <p className="vc-muted">
              Hold <kbd>M</kbd> or click the mic, then speak. Or turn on <strong>Always listen</strong> and just talk; commands run when you pause, and “stop listening” turns it off. These are examples, not exact syntax. Refer to shapes by number, label, colour, or “it”.
            </p>
          </div>
          <button type="button" className="vc-icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="vc-help-grid">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              {g.examples.map((ex) => (
                <button type="button" key={ex} className="vc-example" onClick={() => onTry(ex)} title="Run this command">
                  “{ex}”
                </button>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
