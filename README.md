# Voice Canvas (VoiceCaliDraw)

Try it out: https://piyushke12.github.io/VoiceCaliDraw/

A voice-controlled whiteboard on top of [Excalidraw](https://github.com/excalidraw/excalidraw).
Talk (or type) and it draws: "we have a client, a gateway and a server, client calls gateway, put a database under the server".
Edit by hand any time; Excalidraw works exactly as it normally does.

![Voice Canvas demo: typing a description draws a diagram with icons, then "tidy this up" lays it out](docs/demo.gif)

The demo shows typed input; voice goes through the same path.

## How it works

**Every input goes to a language model.** There are no local rules, regexes or fallbacks that guess intent.

1. **Listen.** Chrome's on-device speech recognition (`processLocally: true`) turns speech into text. Audio never leaves the machine.
   Coughs and noise are dropped before any request (too short, or low recogniser confidence).
2. **Ask.** One request per utterance: the new text, the current canvas, and the last few turns (what you said and what the model answered).
3. **Answer in a small DSL.** The model replies with plain lines such as `add server`, `connect client to server`, `tidy`, plus `say "..."` lines that appear in the chat.
4. **Draw.** A deterministic executor applies the lines as they stream in. Unknown references are rejected, not guessed. Each utterance is one undo step shared with mouse edits.

Prompts and examples are in [`PROMPTS.md`](PROMPTS.md) (regenerate with `npm run prompts`).

## Features

- **Voice or typing**, push-to-talk (hold **M**) or **Always listen**.
- **Chat** with the assistant: it can answer questions and ask for clarification; destructive actions ask for confirmation.
- **Meeting mode**: for listening to people talk to each other. The model stays silent unless addressed by name and only draws the design the group agrees on.
- **Icons**: when a box is named "Server", "Redis", "Queue", etc., it becomes a card with a matching line icon (41 Lucide icons, tinted by role). Anything unrecognised stays a plain rectangle. The model never sees the icon list.
- **Tidy**: "tidy up" lays the diagram out left to right, lines up one-to-one chains so arrows are straight, and hangs databases and caches under the service that uses them.
- **Session report**: copy the whole session (turns, DSL, results, trace) for debugging.
- Autosave to IndexedDB.

## Run

```bash
npm install        # also copies Excalidraw fonts into public/
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run build      # type-check + static build in dist/
```

Needs **desktop Chrome** for voice (the first use installs Chrome's English speech pack once). Other browsers can use typed input.
Hosting needs HTTPS for the microphone.

## Configure the model

**Bring your own key (works anywhere, no backend).** Open the menu (top left) → **AI key…**, paste a Google AI Studio key
([get one free](https://aistudio.google.com/apikey)) and save. It is stored only in your browser's local storage and the page calls
Gemini directly, so the key goes to Google and nowhere else. "Remove key" deletes it. Anyone using the same browser profile can read it.

**Or a server-side key (local development).** Create `.env.local` (git-ignored):

```
GEMINI_API_KEY=...            # Google AI Studio key
GEMINI_MODEL=...              # optional, default gemini-3.5-flash-lite
```

`npm run dev` then serves `/api/intent` using that key (`server/middleware.ts`), and the key is never bundled into browser code.
An OpenAI-compatible endpoint can be used instead with `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`
(optional `LLM_NAME`, `LLM_EXTRA_BODY`); `INTENT_PROVIDERS` sets the order and `INTENT_HEDGE_MS` the delay before a backup is tried.
A key saved in the browser takes priority over the server's.

Mind your key's rate limits: the free Gemini tier is small, and every utterance is a request.

## Deploying

Because a key can live in the browser, the app is a static site: `npm run build` and host `dist/` anywhere (Netlify, Cloudflare Pages,
GitHub Pages, S3). Serve it over HTTPS so the microphone works. There is no server to run.

## Code map

| Path | Responsibility |
|---|---|
| `server/` | System prompt, examples, Meeting rules, provider calls and hedging, validation of model output. Runs in the browser with your own key, or behind `/api/intent` in dev (`middleware.ts`) |
| `src/voice/` | `useVoice`: one request per input, streaming answer, executing commands, chat messages, speech wiring |
| `src/speech/` | On-device recognition, noise/low-signal filter |
| `src/llm/` | Client for `/api/intent`, canvas summary sent to the model |
| `src/dsl/` | Parser for the model's line DSL |
| `src/commands/` | Resolves references and executes commands atomically; layout (tidy, untangle) |
| `src/scene/` | The only Excalidraw-specific code: elements, arrows and bindings, stable numbers, `layoutGraph` (pure layout) |
| `src/icons/` | Label to icon matching and the icon registry (`public/library/icons.json`, built by `scripts/build-icon-pack.cjs`) |
| `src/chat/`, `src/ui/` | Chat panel, voice dock, help |
| `src/storage/` | IndexedDB autosave |
| `scripts/meeting/` | Meeting transcripts for testing (a synthetic one, and real excerpts from a CC0 dataset) with a script to play them aloud |

## Testing a meeting

`scripts/meeting/play.ps1` reads a transcript aloud with a different voice per speaker so the app can "listen" through the mic.
`scripts/meeting/real/` holds anonymised excerpts from the Software Maintenance Meetings dataset (Zenodo 8393411, CC0).
