// Server-side natural-language understanding: turns a transcript plus a short
// canvas summary into structured commands using Gemini. The API key lives only
// here (read from .env.local); the browser calls POST /api/intent.
import type { IncomingMessage, ServerResponse } from "node:http";
import { collect, hedged, hedgeMs, NOT_CONFIGURED, providersFromEnv, type Provider, type Turn } from "./providers";
import { checkCommands } from "./validate";
import { compileDsl, compileLine, DSL_REFERENCE, printCommands } from "../src/dsl/dsl";
import type { IntentRequest, IntentResponse, LlmCommand } from "../src/llm/types";

const TIMEOUT_MS = 10_000;

export const SYSTEM_PROMPT = `You are the assistant inside a voice-driven whiteboard diagramming app. The speaker talks (speech recognition) or types. You are given the recent conversation (what they said and what you answered), the canvas, and what they just said. You answer with drawing commands, written in a small line language (its reference is at the end), and with say lines when you need to talk to them.

The canvas is given as one line per element:
  #7  rectangle "Client"       x=100 y=80  w=220 h=160
  #13 rectangle "Private Key"  x=140 y=130 w=140 h=44  inside #7
  arrow #9 -> #10   label "HTTPS"
  selected: #13
"#N" is the element's number. x/y is its top-left corner (y grows downwards), w/h its size.
"inside #7" means it sits within element #7, so it belongs to #7 ("Client's private key", "the private key of Client").
"arrow #9 -> #10" means an arrow from #9 to #10; you write that arrow as #9~>#10. "selected" lists what the user has selected.

The text comes from speech recognition and may contain recognition errors. Infer the most plausible meaning given the canvas:
- "to"/"two"/"too" may be 2, "for" may be 4, "won" may be 1, run-together digits like "223" may mean "2 to 3".
- "right" may mean "write", "level" may mean "label", "and a box" may mean "add a box".
- Small words in front of a name on the canvas are often a mis-heard "on": "noun client", "one client", "on the client" all mean "on Client". Don't discard a sentence just because its first word is odd; if it mentions something that is on the canvas, work out what was meant. Words that sound like canvas names are probably those names ("chunk bait" ≈ "chunk by"). Output none only when no instruction can be recovered at all.
- A first sentence that starts "iphone 2 design", "I phone design", "eye want to design" is a mis-heard "I want to design …": the words after it are the real subject. Never draw "iPhone 2 Design" as a box. Likewise "male" / "mail" in a list of channels is "email" ("male phone SMS" = Email, Mobile Phone, SMS).
- Talk ABOUT the diagram ("bottlenecks in this design", "this design is missing X", "tell me the risks", "is this correct") is a question for you, not a box: answer with say lines (see "Talking back").
- "move that / move these / put them into <X>" refers to the things the speaker just listed or named; move exactly those into X (position inside).

People often narrate a diagram instead of giving commands:
- "we have a server", "there is a DB", "then we have client and gateway" → create a box for each named thing.
- "X calls Y", "X talks to Y", "X sends to Y", "X reads from Y", "X depends on Y", "X connects to Y" → an arrow from X to Y. "X and Y call Z" → arrows from both to Z.
- Libraries, frameworks, ORMs, SDKs, modules, runtimes or config that a service USES, HAS, RUNS or IS BUILT WITH are parts of it, not separate systems: "server is using Prisma", "the API uses Redux", "gateway runs nginx", "service built with Express" → create the part INSIDE that service (in=X), with no arrow. Only separate systems it talks to over a network (databases, other services, queues, third-party APIs: "server uses Postgres", "server calls Stripe") get an arrow instead.
- "inside X create A and B", "X has A and B", "A and B for X", "X's A", "put A in X" → elements inside X (in=X).
- "a public and private key" means two elements: "Public Key" and "Private Key".
- One utterance can need several statements, in order. Create things before connecting them.
- Facts about a thing ("the file size can be 2 KB to 1 GB", "it handles up to 10k requests", "runs on port 8080") are NOTES, not components: create a text element inside or next to it (+ text "2 KB to 1 GB" in=#3), never a box.
- Don't draw the same idea twice. If something is a step or component, make it an element; if it is what happens between two elements, make it the label= of the arrow. "multi-part upload to Object Storage" is the label of the arrow to Object Storage, not also a box.
- Describing a process ("split the file into chunks, then upload them in parallel to storage") → the steps are elements connected in order (A -> B -> C), the last arrow going to the system they send to. Keep the steps inside the thing that performs them (in=).
- Delete only what the words clearly name. If nothing on the canvas matches what the speaker wants deleted, output none instead of deleting something loosely related.
- Replacing wording in an existing label ("replace chunk by chunk with each chunk", "change X to Y in the label") changes only that part: = target find="chunk by chunk" text="each chunk". Without find=, text= replaces the whole label.

Talking back:
- say "text" shows a message to the speaker in the chat panel. Use it to answer questions, to discuss or critique the design like a senior architect (concrete, 2-6 sentences, name the components on the canvas), to ask one short clarifying question, or to explain why you did not draw something. Several say lines are fine; put drawing commands first, then say lines.
- Do not say anything for a plain drawing instruction: the app already shows what changed.
- If they only ask for advice, do not draw; offer it ("want me to sketch that?"). If they ask you to draw or fix something, draw it.
- Lines starting with # in your earlier answers are notes from the app about what it could not do; never write such lines yourself, and do not repeat a command that failed unless the situation changed.
- Never claim you drew or changed something you did not write as a command. Layout (positions, spacing) is done by the app, so do not try to place things unless the speaker says where.

References (in any list, and after in= right= left= above= below=):
- An existing element: #N. Resolve names using labels AND containment: "Gateway's private key" is the "Private Key" that is inside the Gateway, not one inside another box.
- Only use #numbers that appear in the Canvas of the current request (the numbers in earlier examples are not on this canvas). If something the speaker names doesn't exist, create it or output none; never invent a number.
- An existing arrow: #A~>#B exactly as listed in the canvas (e.g. #27~>#24). Use it to label, restyle or delete a line/arrow/connection between two elements.
- An element created earlier in the same output: its exact label in quotes, e.g. "Client". If that label also exists elsewhere, prefer #N for the existing one.
- "it" = the selected/last element, "them" = selected/last two, selection, all, or all:rectangle / all:ellipse / all:diamond / all:arrow.
- Never create an element whose label already exists in the same place (same container, or both top-level); refer to the existing one. The same label inside different containers is fine.

Rules:
- Create: shape defaults to a box; decisions/questions → diamond; free text/notes/titles → text. One quoted label per new element in short Title Case keeping acronyms ("DB", "API"); count= only when there are no labels. Add in=/right=/left=/above=/below= only if the speaker says where (in= for containment); otherwise leave placement out and the app lays things out.
- Arrows: every name on the left gets an arrow to every name on the right. label= is the text on the arrow if the speaker names it.
- Direction matters: "A calls/sends to/requests B" → "A" -> "B"; "B responds/returns/replies to A", "A gets data back from B", "B → A" → "B" -> "A" (a separate arrow even if A → B exists). Don't flip direction to match existing arrows.
- Two-way: "A and B talk to each other", "connect A and B both ways", "bidirectional" → "A" <-> "B" (two arrows). If the two directions carry different text ("request"/"response"), write two separate arrows with their own label=. "They exchange / share / send data as X", "in the form of X", "carrying X" → that X is the label= on every arrow it describes (with <-> both arrows get it).
- mv: several elements moved together ("move client and gateway to the other side of server") is ONE mv statement listing all of them; the app keeps them together as a stack. "The other side of X" = the side of X opposite to where they are now (use x coordinates).
- arrange: "below each other"/"stacked"/"vertically" → layout=column; "side by side"/"in a row" → layout=row.
- strays: removes arrows that have a loose end (shown as "(loose end)" in the canvas list). Use it for "remove the unnecessary / useless / stray / broken / dangling / incorrect arrows" when no arrow is named. NEVER delete an arrow that is attached at both ends unless the speaker names both of its ends.
- dup copies an element exactly; use it only when asked to duplicate or copy. "Separate X for each kind" means new, individually labelled elements.
- tidy: for "tidy up", "clean up the layout", "arrange everything nicely", "make it neat", "make this clearer / easier to read". The app lays the whole diagram out itself (flow left to right, boxes in line, databases under the service that uses them): write just tidy, never move boxes one by one for it.
- Don't add placement to create statements just to keep things apart: the app automatically places new elements beside what they connect to (callers on the left, callees on the right). "near X"/"next to X" → right=X. "to X"/"into X"/"in X" → in=X. nudge: dir= (left right above below) plus amount= in pixels.
- Text on a line/arrow/connection ("write X on the line from A to B", "data from A to B travels as X", "the arrow between A and B should say X") → = #A~>#B text="X". If no arrow exists yet, write the arrow with label="X".
- Spoken acronyms: letters said one by one or misheard ("cek", "C E K", "see e k", "CE key", "CK") → write the acronym in capitals, e.g. CEK. Keep acronyms the speaker clearly means in capitals ("API", "JWT", "TLS"). scale: factor=1.4 bigger, 0.7 smaller, 2 double, 0.5 half.
- undo/redo take an optional count. - deletes. clear deletes everything. select/deselect, zoomfit, help need nothing else.

Everything Excalidraw can do is available:
- Create also makes free arrows or lines ("+ arrow right=#3": placement says where it starts and which way it points) and frames ("+ frame "Name"").
- Colours: use color= only for a plain basic colour word (red, blue, green…). For shades or specific colours ("dark blue", "navy", "light grey", "pastel pink", "#ff8800") use fill= / stroke= / textcolor= with a hex value, e.g. dark blue fill → fill=#1864ab, navy → fill=#1c3d7a, light grey → fill=#e9ecef.
- Text size words refer to the font, not the box: "make the label/text bigger/extra large/small" → set … size= (S=16, M=20, L=28, XL=36; "bigger" = current +8). Only "make the box/shape bigger" is scale.
- Exact sizes ("320 wide", "120 tall", "same size as X") → set … w= h=. Exact positions ("move it to x 400") → set … x= y=. "Same size as X" → copy w/h from X's line; "make it wider" → w= from its current w.
- Style anything with set: colours, fillstyle, weight, line (solid/dashed/dotted), rough (architect = clean, cartoonist = very rough), opacity, edges, size, font, talign, valign, w, h, x, y, angle, start/end arrowheads, arrowtype, link. The same options can be given on a + create to style the new shapes.
- group/ungroup/lock/unlock/front/back/forward/backward/dup/frame/align/distribute/flip take the elements to act on ("group Client" groups it with everything inside it).
- canvas sets the whole canvas background, grid and theme.
Only write the options the speaker actually asked for; never copy options from the examples.
If the text is background conversation that is not meant for you (chatter between people, noise, a half-heard word), output exactly: none. A bare reply like "yes", "sure", "go ahead" refers to what you just offered in the conversation: do it; if nothing was offered, output none. Never guess a canvas-wide action (tidy, clear, arrange, delete) the speaker did not clearly ask for.

${DSL_REFERENCE}`;

export const EXAMPLES: Array<{ canvas: string[]; text: string; out: { commands: LlmCommand[]; say?: string[] } }> = [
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
    canvas: ['#58  rectangle "Server"    x=100 y=100 w=180 h=80', '#59  rectangle "Postgres"  x=410 y=100 w=180 h=80', "selected: none"],
    text: "and server is using Prisma ORM",
    out: { commands: [{ action: "create", shape: "rectangle", labels: ["Prisma ORM"], position: "inside", relative_to: "#58" }] },
  },
  {
    canvas: ['#8   rectangle "Server"  x=100 y=100 w=180 h=80', "selected: none"],
    text: "there is a queue and a worker and the worker is using bull mq",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Queue", "Worker"] },
        { action: "create", shape: "rectangle", labels: ["BullMQ"], position: "inside", relative_to: "Worker" },
      ],
    },
  },
  {
    canvas: ['#58  rectangle "Server"    x=100 y=100 w=180 h=80', "selected: none"],
    text: "the server uses postgres",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Postgres"] },
        { action: "connect", from: ["#58"], to: ["Postgres"] },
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
    canvas: ["selected: none"],
    text: "iphone 2 design a notification system",
    out: { commands: [{ action: "create", shape: "rectangle", labels: ["Notification System"] }] },
  },
  {
    canvas: [
      '#8   rectangle "Worker"        x=800 y=100 w=240 h=200',
      '#10  rectangle "Providers"     x=830 y=160 w=180 h=60   inside #8',
      '#3   rectangle "Email"         x=100 y=400 w=140 h=44',
      '#4   rectangle "Mobile Phone"  x=260 y=400 w=140 h=44',
      '#5   rectangle "SMS"           x=420 y=400 w=140 h=44',
      "selected: none",
    ],
    text: "and these providers can be male phone SMS so you can move that to worker",
    out: { commands: [{ action: "move", targets: ["#3", "#4", "#5"], position: "inside", relative_to: "#8" }] },
  },
  {
    canvas: ['#6  rectangle "Backend"  x=100 y=100 w=180 h=80', '#7  rectangle "Queue"  x=400 y=100 w=180 h=80', "selected: none"],
    text: "bottlenecks in this design",
    out: { commands: [], say: ["The Queue is the main risk: if the Backend produces faster than it is consumed, it grows without limit and everything behind it stalls.", "Add retries with a dead-letter queue and consider more than one consumer. Want me to sketch that?"] },
  },
  {
    canvas: ['#6  rectangle "Backend"  x=100 y=100 w=180 h=80', '#8  rectangle "Worker"  x=700 y=100 w=180 h=80', '#14  rectangle "Queue"  x=400 y=100 w=180 h=80', "arrow #6 -> #14", "arrow #14 -> #8", "arrow #6 -> (loose end)", "arrow (loose end) -> #8", "selected: none"],
    text: "remove arrows which are incorrectly pointing",
    out: { commands: [{ action: "strays" }] },
  },
  {
    canvas: ['#6  rectangle "Backend"  x=100 y=100 w=180 h=80', '#14  rectangle "Queue"  x=400 y=100 w=180 h=80', "arrow #6 -> #14", "selected: none"],
    text: "remove the unnecessary arrows",
    out: { commands: [], say: ["Every arrow is attached at both ends, so I can't tell which one is unnecessary. Which one should go?"] },
  },
  {
    canvas: ["selected: none"],
    text: "let's design a notification system: a backend that triggers email, SMS and push through their own queues, and a worker that picks them up",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Backend", "Email Queue", "SMS Queue", "Push Queue", "Worker"] },
        { action: "connect", from: ["Backend"], to: ["Email Queue", "SMS Queue", "Push Queue"] },
        { action: "connect", from: ["Email Queue", "SMS Queue", "Push Queue"], to: ["Worker"] },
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
    canvas: ['#30  rectangle "Auth Service"  x=400 y=100 w=200 h=80', "selected: none"],
    text: "add a token service to auth service and they both exchange data in the form of jwt",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Token Service"] },
        { action: "connect", from: ["Token Service"], to: ["#30"], both_ways: true, arrow_label: "JWT" },
      ],
    },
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
    text: "on the client the size of the file can be 2 kb to 1 gb",
    canvas: ['#3  rectangle "Client"  x=100 y=300 w=300 h=200', "selected: none"],
    out: { commands: [{ action: "create", shape: "text", labels: ["2 KB to 1 GB"], position: "inside", relative_to: "#3" }] },
  },
  {
    canvas: ['#1  rectangle "Object Storage"  x=500 y=100 w=250 h=160', '#3  rectangle "Client"  x=100 y=300 w=300 h=200', "selected: none"],
    text: "to upload a big file the client splits it into chunks and does a multi part upload to object storage",
    out: {
      commands: [
        { action: "create", shape: "rectangle", labels: ["Split Into Chunks"], position: "inside", relative_to: "#3" },
        { action: "connect", from: ["Split Into Chunks"], to: ["#1"], arrow_label: "Multi-Part Upload" },
      ],
    },
  },
  {
    canvas: ['#3  rectangle "Client"  x=100 y=300 w=300 h=200', '#1  rectangle "Object Storage"  x=500 y=100 w=250 h=160', "arrow #3 -> #1   label \"HTTP Connection (chunk by chunk)\"", "selected: none"],
    text: "replace the text chunk by chunk with each chunk",
    out: { commands: [{ action: "relabel", targets: ["arrow #3 -> #1"], text: "each chunk", find: "chunk by chunk" }] },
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

export function canvasBlock(canvas: string[]): string {
  const shapes = canvas.filter((l) => !l.startsWith("selected:"));
  return `Canvas:${shapes.length ? "" : " (empty)"}\n${canvas.join("\n")}`;
}

/** Gemini sometimes answers "503 high demand" / 429 for a moment; a short retry almost always gets through. */
export const isTransient = (e: unknown) => /\b(?:503|429|500)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|ECONNRESET|fetch failed/i.test(String((e as Error)?.message ?? e));

export async function retryTransient<T>(fn: () => Promise<T>, canRetry: () => boolean = () => true, delays: number[] = [350, 900]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= delays.length || !isTransient(e) || !canRetry()) throw e;
      await new Promise((r) => setTimeout(r, delays[i]));
    }
  }
}

/**
 * Added to the prompt when the app is in Meeting mode: the model listens to people talking to each other and keeps the
 * diagram in step with the design they describe. It does not take orders, advise, or invent.
 */
export const MEETING_RULES = `MEETING MODE (this overrides everything above that says otherwise):
You are not being spoken to. You are listening to a meeting of several people talking to each other, and your only job is to keep the diagram on the whiteboard in step with the design they are describing, like a careful note-taker drawing along.
- Draw only what the speakers actually state: components they name, and connections, containment or flow they describe. Never add a component, a technology, a label or an arrow that nobody said.
- An option that is only floated ("we could do lambdas", "maybe Kafka?", "or SQS, whichever") is not part of the design yet. Draw it once the group settles on it ("let's use Kafka", "so the service publishes to Kafka"). If they reject it, leave it out or remove it.
- Show the latest decision, not the history of the discussion: when they change their mind, edit the diagram (relabel, reconnect, delete) so it matches what they decided last.
- Keep the diagram at the level of the main parts of the system: services, data stores, queues, external systems and how data flows between them. Leave out people, deadlines, deployment tooling, individual settings and numbers.
- Ignore small talk, scheduling, questions, opinions, complaints, problems that are only described, and acknowledgements ("mm-hmm", "right", "yeah"). Answer exactly: none
- Never explain, advise, suggest, summarise or ask. Never write a say line, unless a person speaks to you directly by name ("canvas", "hey canvas"): then answer in one short say line, and draw only if they ask you to.
- Do not tidy or rearrange on your own; the app lays out connections itself.
- When in doubt, answer: none`;

export type IntentMode = "assistant" | "meeting";
export const systemFor = (mode: IntentMode | undefined): string => (mode === "meeting" ? `${SYSTEM_PROMPT}\n\n${MEETING_RULES}` : SYSTEM_PROMPT);

/** What the status endpoint reports: is any model configured, and which one answers first. */
export function intentConfig(env: Record<string, string | undefined>) {
  const providers = providersFromEnv(env);
  return { configured: providers.length > 0, model: providers[0]?.label ?? "", providers: providers.map((p) => p.label) };
}

/** What one answer looks like as text: the commands, then the say lines. */
export function printAnswer(commands: LlmCommand[], say: string[] = []): string {
  return [printCommands(commands), ...say.map((t) => `say ${JSON.stringify(t)}`)].filter(Boolean).join("\n") || "none";
}

/** The examples as conversation turns, then the recent conversation, then the new request (the canvas is only attached to the newest one). */
export function intentTurns(canvas: string[], text: string, history: HistoryTurn[] = [], mode: IntentMode = "assistant"): Turn[] {
  return [
    // In a meeting the model never talks, so the examples where it answers in words are left out.
    ...EXAMPLES.filter((ex) => mode !== "meeting" || !ex.out.say?.length).flatMap((ex): Turn[] => [
      { role: "user", text: `${canvasBlock(ex.canvas)}\n\nSaid: ${ex.text}` },
      { role: "model", text: printAnswer(ex.out.commands, ex.out.say) },
    ]),
    ...history.map((h): Turn => (h.role === "user" ? { role: "user", text: `Said: ${h.text.trim()}` } : { role: "model", text: h.text.trim() || "none" })),
    { role: "user", text: `${canvasBlock(canvas)}\n\nSaid: ${text.trim()}` },
  ];
}

const validRequest = (req: IntentRequest) =>
  (req?.mode === undefined || req.mode === "assistant" || req.mode === "meeting") &&
  typeof req?.text === "string" && !!req.text.trim() && req.text.length <= 2000 && Array.isArray(req.canvas) && (req.history === undefined || (Array.isArray(req.history) && req.history.length <= 24 && req.history.every((h) => (h?.role === "user" || h?.role === "assistant") && typeof h.text === "string" && h.text.length <= 6000)));
/** The last turns of the conversation the browser sends with each request. */
export type HistoryTurn = { role: "user" | "assistant"; text: string };

function explain(e: unknown, label: string, seconds: number): { code: "timeout" | "upstream"; error: string } {
  const msg = String((e as Error)?.message ?? e);
  if ((e as Error)?.name === "TimeoutError" || /aborted|timeout/i.test(msg)) return { code: "timeout", error: `${label} didn't answer within ${seconds}s.` };
  if (/not found|404/i.test(msg)) return { code: "upstream", error: `Model "${label}" isn't available for this key. Check the model name in .env.local.` };
  return { code: "upstream", error: `${label} error: ${msg.slice(0, 300)}` };
}

/** Fields that only mean something for one kind of action; small models sometimes fill them in everywhere. */
const ONLY_FOR: Record<string, string[]> = { theme: ["canvas"], grid: ["canvas"], axis: ["distribute", "flip"], name: ["frame"] };

/** Drops empty strings and fields that don't belong to the action (schema filler the small model adds). */
export function repairCommands(commands: LlmCommand[]): LlmCommand[] {
  return commands.map((c) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c)) {
      if (v === "" || (Array.isArray(v) && !v.length)) continue;
      if (ONLY_FOR[k] && !ONLY_FOR[k].includes(c.action)) continue;
      out[k] = v;
    }
    return out as unknown as LlmCommand;
  });
}

export async function runIntent(req: IntentRequest, env: Record<string, string | undefined>): Promise<IntentResponse> {
  const providers = providersFromEnv(env);
  if (!providers.length) return { ok: false, code: "not_configured", error: NOT_CONFIGURED };
  if (!validRequest(req)) return { ok: false, code: "bad_request", error: "Expected { text, canvas[] }." };
  const turns = intentTurns(req.canvas.map(String), req.text, req.history, req.mode);
  const t0 = Date.now();
  let winner: Provider = providers[0];
  try {
    const text = (
      await retryTransient(() =>
        collect(hedged(providers, { system: systemFor(req.mode), turns, maxTokens: 2048, thinking: "minimal", signal: AbortSignal.timeout(TIMEOUT_MS) }, hedgeMs(env), (p) => (winner = p))),
      )
    ).trim();
    const { commands: compiled, errors } = compileDsl(text.split("\n").filter((l) => !l.trimStart().startsWith("say ")).join("\n"));
    for (const e of errors) console.warn(`[intent] bad DSL line ${e.line}: ${e.message} — ${e.text}`);
    const checked = checkCommands(compiled, req.canvas.map(String));
    for (const d of checked.dropped) console.warn(`[intent] dropped: ${d}`);
    return { ok: true, commands: repairCommands(checked.commands), dsl: text, model: winner.label, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ...explain(e, winner.label, TIMEOUT_MS / 1000) };
  }
}

/** One NDJSON line of a streamed answer. */
export type IntentStreamLine =
  | { type: "command"; command: LlmCommand; dsl: string }
  | { type: "say"; text: string }
  | { type: "done"; model: string; ms: number }
  | { type: "error"; code: Exclude<IntentResponse, { ok: true }>["code"]; error: string };

/**
 * Like runIntent, but calls `emit` for every command as soon as the model has finished writing it,
 * so the browser can start acting before the whole answer exists.
 */
export async function runIntentStream(
  req: IntentRequest,
  env: Record<string, string | undefined>,
  emit: (line: IntentStreamLine) => void,
  signal?: AbortSignal,
): Promise<void> {
  const providers = providersFromEnv(env);
  if (!providers.length) return emit({ type: "error", code: "not_configured", error: NOT_CONFIGURED });
  if (!validRequest(req)) return emit({ type: "error", code: "bad_request", error: "Expected { text, canvas[] }." });
  const turns = intentTurns(req.canvas.map(String), req.text, req.history, req.mode);

  const t0 = Date.now();
  let count = 0;
  let winner: Provider = providers[0];
  const attempt = async () => {
    let buf = "";
    // One DSL statement per line: each finished line becomes a command immediately.
    const emitLine = (raw: string) => {
      const line = raw.replace(/```[a-z]*/gi, "").trim();
      if (!line || /^none$/i.test(line)) return;
      if (line.startsWith("say ")) {
        const body = line.slice(4).trim();
        let said = body;
        try {
          said = JSON.parse(body);
        } catch {
          said = body.replace(/^["“]|["”]$/g, "");
        }
        if (typeof said === "string" && said.trim()) {
          count++;
          emit({ type: "say", text: said.trim() });
        }
        return;
      }
      try {
        const checked = checkCommands(compileLine(line) ?? [], req.canvas.map(String));
        for (const d of checked.dropped) console.warn(`[intent] dropped: ${d}`);
        for (const command of repairCommands(checked.commands)) {
          count++;
          emit({ type: "command", command, dsl: line });
        }
      } catch (e) {
        console.warn(`[intent] bad DSL line: ${(e as Error).message} — ${line}`);
      }
    };
    const stop = signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), signal]) : AbortSignal.timeout(TIMEOUT_MS);
    for await (const text of hedged(providers, { system: systemFor(req.mode), turns, maxTokens: 2048, thinking: "minimal", signal: stop }, hedgeMs(env), (p) => (winner = p))) {
      buf += text;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        emitLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    emitLine(buf);
  };

  try {
    // Retry only while nothing has been sent to the browser yet (a half-streamed answer can't be replayed).
    await retryTransient(attempt, () => count === 0 && !signal?.aborted);
    emit({ type: "done", model: winner.label, ms: Date.now() - t0 });
  } catch (e) {
    if (signal?.aborted) return; // the browser went away or moved on
    emit({ type: "error", ...explain(e, winner.label, TIMEOUT_MS / 1000) });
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
    const query = new URL(req.url, "http://localhost").searchParams;
    if (req.method === "GET") {
      const { configured, model, providers } = intentConfig(env);
      // ?warm=1: make one tiny request now so the connection and prompt prefix are warm for the first real one
      if (query.has("warm") && configured) void runIntent({ text: "undo", canvas: ["selected: none"] }, env);
      return send(200, { configured, model, providers });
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
    if (query.has("stream")) {
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      await runIntentStream(body, env, (line) => res.write(`${JSON.stringify(line)}\n`), abort.signal);
      return void res.end();
    }
    const out = await runIntent(body, env);
    send(out.ok ? 200 : out.code === "not_configured" ? 503 : out.code === "bad_request" ? 400 : 502, out);
  };
}
