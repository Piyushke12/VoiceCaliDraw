// Compact, model-friendly description of the canvas, rebuilt on every change.
// Example:
//   #7  rectangle "Client"       x=100 y=80  w=220 h=160
//   #13 rectangle "Private Key"  x=140 y=130 w=140 h=44  inside #7
//   arrow #9 -> #10   label "HTTPS"
//   selected: #13
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { summarizeNodes } from "./summarize";
import { Draft } from "../scene/draft";
import type { HandleRegistry } from "../scene/handles";

/** Builds the summary from live Excalidraw elements. */
export function buildSceneSummary(elements: readonly ExcalidrawElement[], handles: HandleRegistry, selectedIds: string[]): string[] {
  const nodes = new Draft(elements, handles.clone()).nodes();
  return summarizeNodes(nodes, selectedIds);
}

export { summarizeNodes };
