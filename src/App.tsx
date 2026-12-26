import { CaptureUpdateAction, Excalidraw, hashElementsVersion, MainMenu, WelcomeScreen } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildSceneSummary } from "./llm/sceneSummary";
import { HandleRegistry, isNameable } from "./scene/handles";
import { relaneArrows } from "./scene/lanes";
import { CURRENT_SCENE_ID, loadScene, persistableAppState, requestPersistence, saveScene } from "./storage/db";
import { Badges } from "./ui/Badges";
import { HelpDialog } from "./ui/HelpDialog";
import { HistoryPanel } from "./ui/HistoryPanel";
import { HashIcon, ListIcon } from "./ui/icons";
import { VoiceDock } from "./ui/VoiceDock";
import { isGhost } from "./voice/ghost";
import { useVoice } from "./voice/useVoice";

const BADGES_KEY = "vc.showBadges";

export default function App() {
  const [initialData, setInitialData] = useState<ExcalidrawInitialDataState | null | undefined>(undefined);
  const handles = useRef(new HandleRegistry());

  useEffect(() => {
    loadScene()
      .then((rec) => {
        if (rec) {
          handles.current = HandleRegistry.fromJSON(rec.handles);
          setInitialData({ elements: rec.elements, appState: rec.appState, files: rec.files });
        } else {
          setInitialData(null);
        }
      })
      .catch(() => setInitialData(null));
    void requestPersistence();
  }, []);

  if (initialData === undefined) return <div className="vc-boot">Loading…</div>;
  return <Editor initialData={initialData} handles={handles} />;
}

function Editor({ initialData, handles }: { initialData: ExcalidrawInitialDataState | null; handles: React.MutableRefObject<HandleRegistry> }) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [scene, setScene] = useState<{ elements: readonly ExcalidrawElement[]; appState: AppState | null }>({ elements: [], appState: null });
  const [showBadges, setShowBadges] = useState(() => localStorage.getItem(BADGES_KEY) !== "0");
  const [showHistory, setShowHistory] = useState(false);
  // What the language model sees: rebuilt on every canvas change, so it is ready the moment you speak.
  const canvasSummary = useRef<string[]>(["selected: none"]);
  const [summaryView, setSummaryView] = useState<string[]>(canvasSummary.current);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  apiRef.current = api;
  const voice = useVoice(api, handles, canvasSummary);

  // Dev-only hook for automated browser tests.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __vc: unknown }).__vc = { api, handles, run: voice.handleText, setHandsFree: voice.setHandsFree };
  }, [api, handles, voice.handleText, voice.setHandsFree]);

  // ───────── autosave (debounced) ─────────
  const saveTimer = useRef<number | undefined>(undefined);
  const latest = useRef<{ elements: readonly ExcalidrawElement[]; appState: AppState; files: BinaryFiles } | null>(null);
  const flush = useCallback(() => {
    const l = latest.current;
    if (!l) return;
    void saveScene({
      id: CURRENT_SCENE_ID,
      name: l.appState.name ?? "Untitled",
      elements: l.elements.filter((e) => !e.isDeleted),
      appState: persistableAppState(l.appState),
      files: l.files,
      handles: handles.current.toJSON(),
    }).catch((e) => console.error("Autosave failed", e));
  }, [handles]);

  useEffect(() => {
    const onHide = () => flush();
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [flush]);

  // ───────── scene change → badges + autosave ─────────
  const raf = useRef(0);
  const lastKey = useRef("");
  const onChange = useCallback(
    (allElements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      // Faded preview shapes are never numbered, summarised, saved or shown in badges.
      const elements = allElements.some(isGhost) ? allElements.filter((e) => !isGhost(e)) : allElements;
      // Excalidraw calls onChange on every render; ignore calls where nothing we care about changed.
      const key = [
        hashElementsVersion(elements),
        appState.scrollX,
        appState.scrollY,
        appState.zoom.value,
        appState.width,
        appState.height,
        appState.offsetLeft,
        appState.offsetTop,
        appState.theme,
        appState.viewBackgroundColor,
        appState.name,
        Object.keys(appState.selectedElementIds).join(","),
        appState.selectedElementsAreBeingDragged,
        appState.isResizing,
        appState.isRotating,
      ].join("|");
      if (key === lastKey.current) return;
      lastKey.current = key;

      // Two-way arrows sit on separate lanes; Excalidraw collapses them onto one line whenever a shape is moved.
      // Once the drag/resize/rotate is over, put them back (never mid-gesture, so we don't fight Excalidraw).
      if (!appState.selectedElementsAreBeingDragged && !appState.isResizing && !appState.isRotating && !appState.newElement) {
        requestAnimationFrame(() => {
          const live = apiRef.current;
          if (!live) return;
          const fixed = relaneArrows(live.getSceneElementsIncludingDeleted());
          if (fixed) live.updateScene({ elements: fixed, captureUpdate: CaptureUpdateAction.NEVER });
        });
      }

      // Numbers are never reused while something is on the canvas, but an empty canvas starts again at 1
      // (otherwise every reset leaves the counter higher). Undo of a clear brings the old numbers back via customData.handle.
      if (!elements.some(isNameable) && (handles.current.next > 1 || Object.keys(handles.current.map).length)) handles.current = new HandleRegistry();
      handles.current.sync(elements);
      const selectedIds = Object.keys(appState.selectedElementIds).filter((id) => appState.selectedElementIds[id]);
      canvasSummary.current = buildSceneSummary(elements, handles.current, selectedIds);
      latest.current = { elements, appState, files };
      if (saveTimer.current === undefined) {
        saveTimer.current = window.setTimeout(() => {
          saveTimer.current = undefined;
          flush();
        }, 500);
      }
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(() => {
        setScene({ elements, appState });
        setSummaryView(canvasSummary.current);
      });
    },
    [flush, handles],
  );

  // ───────── hold M to talk ─────────
  const { startListening, stopListening, mode } = voice;
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "m" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void startListening();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "m" || isTyping(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      void stopListening();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [startListening, stopListening]);

  const toggleBadges = () =>
    setShowBadges((v) => {
      localStorage.setItem(BADGES_KEY, v ? "0" : "1");
      return !v;
    });

  const theme = scene.appState?.theme ?? "light";

  return (
    <div className={`vc-root theme-${theme}`}>
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData ?? undefined}
        onChange={onChange}
        renderTopRightUI={() => (
          <div className="vc-top-right">
            <button type="button" className={`vc-toggle ${showBadges ? "on" : ""}`} aria-pressed={showBadges} onClick={toggleBadges} title="Show shape numbers">
              <HashIcon /> <span>Numbers</span>
            </button>
            <button type="button" className={`vc-toggle ${showHistory ? "on" : ""}`} aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)} title="Voice history">
              <ListIcon /> <span>History</span>
            </button>
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveToActiveFile />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.Item onSelect={() => voice.setHelpOpen(true)}>Voice commands…</MainMenu.Item>
          <MainMenu.DefaultItems.Help />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Hints.MenuHint />
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Heading>
              Draw with your voice.
              <br />
              Hold <kbd>M</kbd> and say “add a box called Login”.
            </WelcomeScreen.Center.Heading>
            <WelcomeScreen.Center.Menu>
              <WelcomeScreen.Center.MenuItem onSelect={() => voice.setHelpOpen(true)}>See voice commands</WelcomeScreen.Center.MenuItem>
              <WelcomeScreen.Center.MenuItemLoadScene />
              <WelcomeScreen.Center.MenuItemHelp />
            </WelcomeScreen.Center.Menu>
          </WelcomeScreen.Center>
        </WelcomeScreen>
      </Excalidraw>

      {showBadges && <Badges elements={scene.elements} appState={scene.appState} handles={handles.current} />}
      {showHistory && <HistoryPanel history={voice.history} canvasSummary={summaryView} aiModel={voice.llmModel} llmStats={voice.llmStats} onClose={() => setShowHistory(false)} />}

      <VoiceDock
        mode={mode}
        model={voice.model}
        heard={voice.heard}
        pending={voice.pending}
        toast={voice.toast}
        levelSource={voice.micLevel}
        interim={voice.interim}
        live={voice.live}
        preview={voice.preview}
        thinking={voice.thinking}
        llmModel={voice.llmModel}
        handsFree={voice.handsFree}
        hfPhase={voice.hfPhase}
        onToggleHandsFree={() => void voice.setHandsFree(!voice.handsFree)}
        onToggleMic={voice.toggleListening}
        onSubmitText={voice.handleText}
        onConfirm={voice.confirm}
        onPick={voice.pick}
        onCancelPending={voice.cancelPending}
        onUndo={voice.undo}
        onDismissToast={voice.dismissToast}
      />

      {voice.helpOpen && (
        <HelpDialog
          onClose={() => voice.setHelpOpen(false)}
          onTry={(ex) => {
            voice.setHelpOpen(false);
            voice.handleText(ex);
          }}
        />
      )}
    </div>
  );
}
