// "Ghost" preview: shapes the pending words would create, drawn faded on the
// canvas but never saved, never in undo history, and never visible to the parser.
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

export const isGhost = (e: ExcalidrawElement) => (e.customData as { ghost?: boolean } | undefined)?.ghost === true;

/**
 * The elements `next` adds on top of `current`, faded and locked. Returns null when
 * nothing new would appear, or when the preview would need to change existing
 * elements (arrows bind to shapes and edit them), which a ghost can't do safely.
 */
export function ghostsFor(current: readonly ExcalidrawElement[], next: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const have = new Set(current.map((e) => e.id));
  const fresh = next.filter((e) => !have.has(e.id) && !e.isDeleted);
  if (!fresh.length) return null;
  const freshIds = new Set(fresh.map((e) => e.id));
  for (const e of fresh) {
    if (e.type === "arrow" || e.type === "line") return null;
    const container = (e as { containerId?: string | null }).containerId;
    if (container && !freshIds.has(container)) return null;
    if (e.groupIds.length && e.groupIds.some((g) => current.some((c) => c.groupIds.includes(g)))) return null;
  }
  return fresh.map((e) => ({ ...e, opacity: 35, locked: true, customData: { ...(e.customData ?? {}), ghost: true } }) as ExcalidrawElement);
}
