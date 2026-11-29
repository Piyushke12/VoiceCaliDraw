import { sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState } from "@excalidraw/excalidraw/types";
import { isNameable, type HandleRegistry } from "../scene/handles";

interface Props {
  elements: readonly ExcalidrawElement[];
  appState: AppState | null;
  handles: HandleRegistry;
}

/** Number badges drawn over the canvas so shapes can be referred to by voice ("box 3"). */
export function Badges({ elements, appState, handles }: Props) {
  if (!appState) return null;
  const items = elements
    .filter(isNameable)
    .map((el) => ({ el, n: handles.get(el.id) }))
    .filter((x): x is { el: ExcalidrawElement; n: number } => x.n !== undefined);

  return (
    <div className="vc-badges" aria-hidden="true">
      {items.map(({ el, n }) => {
        const anchorX = el.type === "ellipse" ? el.x + el.width * 0.15 : el.x;
        const anchorY = el.type === "ellipse" ? el.y + el.height * 0.15 : el.type === "diamond" ? el.y + el.height / 2 : el.y;
        const { x, y } = sceneCoordsToViewportCoords({ sceneX: anchorX, sceneY: anchorY }, appState);
        const left = x - appState.offsetLeft;
        const top = y - appState.offsetTop;
        if (left < -30 || top < -30 || left > appState.width + 30 || top > appState.height + 30) return null;
        return (
          <span key={el.id} className="vc-badge" style={{ transform: `translate(${left - 11}px, ${top - 11}px)` }}>
            {n}
          </span>
        );
      })}
    </div>
  );
}
