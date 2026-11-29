# Voice Canvas

Voice-controlled diagramming on top of [Excalidraw](https://github.com/excalidraw/excalidraw).
Speech recognition and command parsing run entirely in the browser. There is no backend.

## Run

```bash
npm install        # also copies Excalidraw fonts into public/
npm run dev        # http://localhost:5173
npm test           # parser + resolver unit tests
npm run build      # static site in dist/
```

Speech recognition uses the browser's **on-device** engine (Web Speech API with `processLocally: true`), so
audio never leaves the machine and the app ships no speech model. It needs **desktop Chrome**; the first use
installs Chrome's English speech pack once. Browsers without on-device recognition (Edge, Firefox, Safari)
can still use typed commands. Hosting needs HTTPS for the microphone.

Click the mic or **hold M** and speak, or type in the command box. Turn on **Always listen** to keep the mic open;
each utterance runs when you pause (“stop listening” turns it off). Say “help” for examples.

## Layout

| Path | Responsibility |
|---|---|
| `src/speech/` | On-device speech recognition (push-to-talk and always-listen), biased towards command words and canvas labels |
| `src/audio/` | Mic level meter for the waveform |
| `src/nlu/` | Deterministic parser: normalize → split clauses → typed `Command[]` |
| `src/commands/resolve.ts` | “it”, “box 3”, “the red one”, “login” → elements; asks when ambiguous |
| `src/commands/execute.ts` | Runs one utterance atomically against a draft; placement and overlap avoidance |
| `src/scene/` | The only Excalidraw-specific code: element creation, arrows/bindings, rerouting, stable numbers |
| `src/storage/` | IndexedDB autosave (Dexie) |
| `src/ui/` | Voice dock, number badges, history panel, help |

Each utterance is applied with a single `updateScene` call, so it is one step on
Excalidraw's own undo stack, shared with mouse edits.

## Natural-language understanding (optional, Gemini)

Clear commands are handled instantly by the built-in rules. Anything they don't understand
("we have a server, then client and gateway call server") is sent **as text** to Gemini through the
local dev server, which returns structured commands that run through the same executor (one undo step).

1. Put your Google AI Studio key in `.env.local` (git-ignored): `GEMINI_API_KEY=...`
2. Optionally set `GEMINI_MODEL` (default `gemini-3.5-flash-lite`).
3. Reload the page. No restart is needed; the server re-reads `.env.local` on each request.

The key is only read by `server/intent.ts` (served at `/api/intent` by Vite's dev/preview server);
it is never bundled into browser code. Audio still never leaves the device.
