import Dexie, { type Table } from "dexie";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

export const STORAGE_VERSION = 1;

export interface SceneRecord {
  id: string;
  name: string;
  v: number;
  updatedAt: number;
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  handles: { map: Record<string, number>; next: number };
}

class VoiceCanvasDB extends Dexie {
  scenes!: Table<SceneRecord, string>;
  constructor() {
    super("voice-canvas");
    this.version(1).stores({ scenes: "id, updatedAt" });
  }
}

export const db = new VoiceCanvasDB();
export const CURRENT_SCENE_ID = "default";

/** App-state keys worth persisting; everything else is UI-transient. */
export function persistableAppState(a: AppState): Partial<AppState> {
  return {
    viewBackgroundColor: a.viewBackgroundColor,
    gridSize: a.gridSize,
    scrollX: a.scrollX,
    scrollY: a.scrollY,
    zoom: a.zoom,
    theme: a.theme,
    name: a.name,
  };
}

export async function loadScene(id = CURRENT_SCENE_ID): Promise<SceneRecord | undefined> {
  return db.scenes.get(id);
}

export async function saveScene(rec: Omit<SceneRecord, "v" | "updatedAt">): Promise<void> {
  await db.scenes.put({ ...rec, v: STORAGE_VERSION, updatedAt: Date.now() });
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistence(): Promise<void> {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    /* best effort */
  }
}
