// Server-side natural-language understanding: turns a transcript plus a short
// canvas summary into structured commands using Gemini. The API key lives only
// here (read from .env.local); the browser calls POST /api/intent.
import type { IncomingMessage, ServerResponse } from "node:http";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { INTENT_JSON_SCHEMA, type IntentRequest, type IntentResponse, type LlmCommand } from "../src/llm/types";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const TIMEOUT_MS = 10_000;

const SYSTEM_PROMPT = `You turn one spoken instruction for a whiteboard diagramming app into commands.

The canvas is given as one line per element:
  #7  rectangle "Client"       x=100 y=80  w=220 h=160
  #13 rectangle "Private Key"  x=140 y=130 w=140 h=44  inside #7
  arrow #9 -> #10   label "HTTPS"
  selected: #13
"#N" is the element's number. x/y is its top-left corner (y grows downwards), w/h its size.
"inside #7" means it sits within element #7, so it belongs to #7 ("Client's private key", "the private key of Client").
"arrow #9 -> #10" means an arrow from #9 to #10. "selected" lists what the user has selected.

The text comes from speech recognition and may contain recognition errors. Infer the most plausible meaning given the canvas:
- "to"/"two"/"too" may be 2, "for" may be 4, "won" may be 1, run-together digits like "223" may mean "2 to 3".
- "right" may mean "write", "level" may mean "label", "and a box" may mean "add a box".

People often narrate a diagram instead of giving commands:
- "we have a server", "there is a DB", "then we have client and gateway" → create a box for each named thing.
- "X calls Y", "X talks to Y", "X sends to Y", "X reads from Y", "X depends on Y", "X connects to Y" → connect X to Y (arrow from X to Y). "X and Y call Z" → two arrows.
- "inside X create A and B", "X has A and B", "A and B for X", "X's A", "put A in X" → elements inside X (position "inside", relative_to X).
- "a public and private key" means two elements: "Public Key" and "Private Key".
- One utterance can need several commands, in order. Create things before connecting them.

References (targets, from, to, relative_to):
- An existing element: "#N". Resolve names using labels AND containment: "Gateway's private key" is the "Private Key" that is inside the Gateway, not one inside another box.
- Only use #numbers that appear in the Canvas of the current request (the numbers in earlier examples are not on this canvas). If something the speaker names doesn't exist, create it or return no commands; never invent a number.
- An existing arrow: "arrow #A -> #B" exactly as listed in the canvas (e.g. "arrow #27 -> #24"). Use it to label, restyle or delete a line/arrow/connection between two elements.
- An element created earlier in the same command list: its exact label, e.g. "Client". If that label also exists elsewhere, prefer "#N" references for existing ones.
- "it" = the selected/last element, "them" = selected/last two, "selection", "all", or "all:rectangle" / "all:ellipse" / "all:diamond" / "all:arrow".
- Never create an element whose label already exists in the same place (same container, or both top-level); refer to the existing one. The same label inside different containers is fine.

Field rules:
- create: shape (default "rectangle"; decisions/questions → "diamond"; free text/notes/titles → "text"), labels = one label per new element in short Title Case keeping acronyms ("DB", "API"), count only when no labels. position/relative_to only if the speaker says where (position "inside" for containment); otherwise leave them out and the app lays things out.
- connect: from and to; every element in "from" gets an arrow to every element in "to". arrow_label if the speaker names the arrow.
- Direction matters: "A calls/sends to/requests B" → from A to B; "B responds/returns/replies to A", "A gets data back from B", "B → A" → from B to A (a separate arrow even if A → B exists). Don't flip direction to match existing arrows.
- Two-way: "A and B talk to each other", "connect A and B both ways", "bidirectional" → connect with both_ways true (two arrows). If the two directions carry different text ("request"/"response"), use two connect commands with their own arrow_label.
- move: targets + position ("left"/"right"/"above"/"below"/"inside") + relative_to. Moving several elements together ("move client and gateway to the other side of server") is ONE move command with all of them in targets; the app keeps them together as a stack. "The other side of X" = the side of X opposite to where they are now (use x coordinates).
- arrange: targets + layout. "below each other"/"stacked"/"vertically" → "column"; "side by side"/"in a row" → "row".
- tidy: no fields. Use for "tidy up", "clean up the layout", "arrange everything nicely", "make it neat".
- Don't add position to create commands just to keep things apart: the app automatically places new elements beside what they connect to (callers on the left, callees on the right). "near X"/"next to X" → "right" of X. "to X"/"into X"/"in X" → "inside" X. nudge: targets + position (direction) + optional amount in pixels.
- style: targets + color (+ color_part: fill/stroke/text/auto) and/or stroke_style, stroke_width, no_fill.
- relabel: targets + text. Text on a line/arrow/connection ("write X on the line from A to B", "data from A to B travels as X", "the arrow between A and B should say X") → relabel with targets ["arrow #A -> #B"]. If no arrow exists yet, use connect with arrow_label instead.
- Spoken acronyms: letters said one by one or misheard ("cek", "C E K", "see e k", "CE key", "CK") → write the acronym in capitals, e.g. "CEK". Keep acronyms the speaker clearly means in capitals ("API", "JWT", "TLS"). resize: targets + factor (1.4 bigger, 0.7 smaller, 2 double, 0.5 half).
- undo/redo: times. delete: targets. clear: delete everything. select/deselect, zoom_to_fit, help need nothing else.

Everything Excalidraw can do is available:
- create also supports shape "arrow" or "line" (a free arrow/line; position/relative_to say where it starts and which way it points) and "frame" (labels = frame names).
- Colours: use "color" only for a plain basic colour word (red, blue, green…). For shades or specific colours ("dark blue", "navy", "light grey", "pastel pink", "#ff8800") use background_color / stroke_color / text_color with a hex value, e.g. dark blue fill → background_color "#1864ab", navy → "#1c3d7a", light grey → "#e9ecef".
- Text size words refer to the font, not the box: "make the label/text bigger/extra large/small" → style font_size (S=16, M=20, L=28, XL=36; "bigger" = current +8). Only "make the box/shape bigger" is resize.
- Exact sizes ("320 wide", "120 tall", "same size as X") → style with width/height. Exact positions ("move it to x 400") → style with x/y.
- style accepts ANY of: color (palette name) + color_part, stroke_color / background_color / text_color (any CSS colour, e.g. "#1971c2", "dark blue" → pick a hex, "transparent"), fill_style (hachure, cross-hatch, solid, zigzag), stroke_width (thin, regular, thick, extra_thick), stroke_style (solid, dashed, dotted), sloppiness (architect = clean, artist, cartoonist = very rough), opacity (0-100), edges (sharp, round), font_size (px; S=16, M=20, L=28, XL=36), font_family (hand, normal, code), text_align, vertical_align, width / height (exact px), x / y (exact canvas position), angle (degrees), start_arrowhead / end_arrowhead (none, arrow, bar, dot, circle, circle_outline, triangle, triangle_outline, diamond, diamond_outline, crowfoot_one, crowfoot_many, crowfoot_one_or_many), arrow_type (straight, curved, elbow), link (URL). The same fields can be given on create to style the new shapes. "Same size as X" → width/height copied from X's line; "make it wider" → width from its current w.
- change_type: targets + shape (rectangle, ellipse, diamond): "make DB a circle", "turn it into a diamond".
- duplicate: targets + optional count. group / ungroup / lock / unlock: targets ("group client" groups it with everything inside it).
- bring_to_front / send_to_back / bring_forward / send_backward: targets.
- align: targets + align (left, center, right, top, middle, bottom). distribute: targets + axis (horizontal, vertical). flip: targets + axis.
- frame: optional targets (shapes to put in the frame) + name.
- canvas: background_color, grid (true/false), theme (light/dark) for the whole canvas.
- Arrow targets: "arrow #A -> #B", or "all:arrow" for every arrow.
Only include the fields the speaker actually asked for; never copy fields from the examples.
If the text is not an instruction for the canvas (chatter, complaints, noise), return {"commands": []}.`;

const EXAMPLES: Array<{ canvas: string[]; text: string; out: { commands: LlmCommand[] } }> = [
  {
    canvas: ["selected: none"],
    text: "we have a server",
    out: { commands: [{ action: "create", shape: "rectangle", labels: ["Server"] }] },
  },
  {
    canvas: ['#1  rectangle "Server"  x=400 y=200 w=180 h=80', '#2  rectangle "DB"      x=700 y=200 w=180 h=80', "arrow #1 -> #2", "selected: #2"],
    text: "then we have client and gateway, client and gateway call server",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Client", "Gateway"] },
        { action: "connect", from: ["Client", "Gateway"], to: ["#1"] },
      ],
    },
  },
  {
    canvas: [
      '#7   rectangle "Client"       x=100 y=80  w=220 h=160',
      '#13  rectangle "Private Key"  x=140 y=130 w=140 h=44  inside #7',
      '#9   rectangle "Gateway"      x=100 y=320 w=180 h=80',
      "selected: none",
    ],
    text: "create a public and private key for gateway",
    out: { commands: [{ action: "create", shape: "rectangle", labels: ["Public Key", "Private Key"], position: "inside", relative_to: "#9" }] },
  },
  {
    canvas: [
      '#7   rectangle "Client"       x=100 y=80  w=220 h=200',
      '#13  rectangle "Private Key"  x=140 y=130 w=140 h=44  inside #7',
      '#9   rectangle "Gateway"      x=100 y=320 w=220 h=200',
      '#15  rectangle "Public Key"   x=140 y=370 w=140 h=44  inside #9',
      '#16  rectangle "Private Key"  x=140 y=424 w=140 h=44  inside #9',
      '#11  ellipse   "DB"           x=700 y=200 w=170 h=90',
      "selected: none",
    ],
    text: "move gateway's public key to DB and the private key of client next to client",
    out: {
      commands: [
        { action: "move", targets: ["#15"], position: "inside", relative_to: "#11" },
        { action: "move", targets: ["#13"], position: "right", relative_to: "#7" },
      ],
    },
  },
  {
    canvas: ['#24  rectangle "Server"   x=1211 y=144 w=252 h=141', '#25  rectangle "DB"       x=1255 y=417 w=180 h=80', '#27  rectangle "Gateway"  x=817 y=18 w=180 h=80', "arrow #24 -> #25", "arrow #27 -> #24", "selected: none"],
    text: "give the server a dark blue background with a dashed border",
    out: { commands: [{ action: "style", targets: ["#24"], background_color: "#1864ab", stroke_style: "dashed" }] },
  },
  {
    canvas: ['#24  rectangle "Server"   x=1211 y=144 w=252 h=141', '#25  rectangle "DB"       x=1255 y=417 w=180 h=80', "selected: #25"],
    text: "make the DB label extra large",
    out: { commands: [{ action: "style", targets: ["#25"], font_size: 36 }] },
  },
  {
    canvas: ['#24  rectangle "Server"   x=1211 y=144 w=252 h=141', '#25  rectangle "DB"       x=1255 y=417 w=180 h=80', "selected: none"],
    text: "make the DB 300 wide",
    out: { commands: [{ action: "style", targets: ["#25"], width: 300 }] },
  },
  {
    canvas: ['#24  rectangle "Server"   x=1211 y=144 w=252 h=141', '#25  rectangle "DB"       x=1255 y=417 w=180 h=80', '#27  rectangle "Gateway"  x=817 y=18 w=180 h=80', "arrow #24 -> #25", "arrow #27 -> #24", "selected: none"],
    text: "data coming from gateway to server will be in the form of cek",
    out: { commands: [{ action: "relabel", targets: ["arrow #27 -> #24"], text: "CEK" }] },
  },
  {
    canvas: ['#24  rectangle "Server"   x=1211 y=144 w=252 h=141', '#27  rectangle "Gateway"  x=817 y=18 w=180 h=80', "arrow #27 -> #24", "selected: none"],
    text: "make that line between gateway and server dashed",
    out: { commands: [{ action: "style", targets: ["arrow #27 -> #24"], stroke_style: "dashed" }] },
  },
  {
    canvas: ['#1  rectangle "Login"  x=0 y=0 w=180 h=80  fill=blue', "#2  rectangle  x=260 y=0 w=180 h=80", "#3  rectangle  x=520 y=0 w=180 h=80", "selected: #3"],
    text: "Connect 223 and make the first one red",
    out: {
      commands: [
        { action: "connect", from: ["#2"], to: ["#3"] },
        { action: "style", targets: ["#1"], color: "red", color_part: "auto" },
      ],
    },
  },
  {
    canvas: [
      '#17  rectangle "Server"   x=600 y=300 w=180 h=80',
      '#19  rectangle "Client"   x=910 y=250 w=180 h=80',
      '#20  rectangle "Gateway"  x=910 y=366 w=180 h=80',
      "arrow #19 -> #17",
      "arrow #20 -> #17",
      "selected: none",
    ],
    text: "move client and gateway on the other side of server and put them below each other",
    out: {
      commands: [
        { action: "move", targets: ["#19", "#20"], position: "left", relative_to: "#17" },
        { action: "arrange", targets: ["#19", "#20"], layout: "column" },
      ],
    },
  },
];

function canvasBlock(canvas: string[]): string {
  const shapes = canvas.filter((l) => !l.startsWith("selected:"));
  return `Canvas:${shapes.length ? "" : " (empty)"}\n${canvas.join("\n")}`;
}

let client: GoogleGenAI | null = null;
let clientKey = "";

export function intentConfig(env: Record<string, string | undefined>) {
  return { apiKey: env.GEMINI_API_KEY?.trim() ?? "", model: env.GEMINI_MODEL?.trim() || DEFAULT_MODEL };
}

export async function runIntent(req: IntentRequest, env: Record<string, string | undefined>): Promise<IntentResponse> {
  const { apiKey, model } = intentConfig(env);
  if (!apiKey) return { ok: false, code: "not_configured", error: "GEMINI_API_KEY is not set. Add it to .env.local and restart `npm run dev`." };
  if (typeof req?.text !== "string" || !req.text.trim() || req.text.length > 2000 || !Array.isArray(req.canvas)) {
    return { ok: false, code: "bad_request", error: "Expected { text, canvas[] }." };
  }
  if (!client || clientKey !== apiKey) {
    client = new GoogleGenAI({ apiKey });
    clientKey = apiKey;
  }

  const contents = [
    ...EXAMPLES.flatMap((ex) => [
      { role: "user", parts: [{ text: `${canvasBlock(ex.canvas)}\n\nSaid: ${ex.text}` }] },
      { role: "model", parts: [{ text: JSON.stringify(ex.out) }] },
    ]),
    { role: "user", parts: [{ text: `${canvasBlock(req.canvas.map(String))}\n\nSaid: ${req.text.trim()}` }] },
  ];

  const t0 = Date.now();
  const call = (withThinkingConfig: boolean) =>
    client!.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        responseMimeType: "application/json",
        responseJsonSchema: INTENT_JSON_SCHEMA,
        maxOutputTokens: 16384,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        // Minimal thinking keeps latency low; some models reject this setting, so we retry without it.
        ...(withThinkingConfig ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } : {}),
      },
    });

  try {
    let res;
    try {
      res = await call(true);
    } catch (e) {
      if (/thinking/i.test(String((e as Error)?.message))) res = await call(false);
      else throw e;
    }
    const text = res.text ?? "";
    const parsed = JSON.parse(text) as { commands?: LlmCommand[] };
    return { ok: true, commands: Array.isArray(parsed.commands) ? parsed.commands : [], model, ms: Date.now() - t0 };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if ((e as Error)?.name === "TimeoutError" || /aborted|timeout/i.test(msg)) {
      return { ok: false, code: "timeout", error: `Gemini didn't answer within ${TIMEOUT_MS / 1000}s.` };
    }
    if (/not found|404/i.test(msg)) {
      return { ok: false, code: "upstream", error: `Model "${model}" isn't available for this key. Set GEMINI_MODEL in .env.local (see https://ai.google.dev/gemini-api/docs/models).` };
    }
    return { ok: false, code: "upstream", error: `Gemini error: ${msg.slice(0, 300)}` };
  }
}

/** Connect-style middleware for Vite's dev/preview servers: POST /api/intent, GET /api/intent (status). */
export function intentMiddleware(getEnv: () => Record<string, string | undefined>) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith("/api/intent")) return next();
    const env = getEnv(); // re-read each request, so editing .env.local needs no restart
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET") {
      const { apiKey, model } = intentConfig(env);
      return send(200, { configured: !!apiKey, model });
    }
    if (req.method !== "POST") return send(405, { ok: false, code: "bad_request", error: "Use POST." });
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 20_000_000) return send(413, { ok: false, code: "bad_request", error: "Request too large." });
    }
    let body: IntentRequest;
    try {
      body = JSON.parse(raw);
    } catch {
      return send(400, { ok: false, code: "bad_request", error: "Invalid JSON." });
    }
    const out = await runIntent(body, env);
    send(out.ok ? 200 : out.code === "not_configured" ? 503 : out.code === "bad_request" ? 400 : 502, out);
  };
}
