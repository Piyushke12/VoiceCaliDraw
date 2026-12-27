// The gold set: what was said, what was on the canvas, and what the right answer is. Add the sentences that went wrong
// (the "Copy session" report lists them) so each model is judged on the same real speech.
const NOTIF = [
  '#1   rectangle "Notification System"  x=100 y=100 w=260 h=80',
  '#6   rectangle "Backend"               x=400 y=100 w=180 h=105',
  '#8   rectangle "Worker"                x=1000 y=100 w=196 h=229',
  '#14  rectangle "Queue: SMS"            x=700 y=300 w=180 h=80',
  '#15  rectangle "Email"                 x=700 y=420 w=180 h=80',
  "arrow #1 -> #6",
  "arrow #14 -> #8",
  "selected: none",
];
const EMPTY = ["selected: none"];

export interface Gold {
  said: string;
  canvas: string[];
  dsl: string; // "" means: nothing to do
}

export const GOLD: Gold[] = [
  { said: "we have a server", canvas: EMPTY, dsl: '+ "Server"' },
  { said: "add a database", canvas: EMPTY, dsl: '+ "Database"' },
  { said: "iphone 2 design a notification system", canvas: EMPTY, dsl: '+ "Notification System"' },
  { said: "and these providers can be email mobile phone and SMS", canvas: NOTIF.slice(0, 1).concat("selected: #1"), dsl: '+ "Email", "Mobile Phone", "SMS" in=#1\narrange "Email", "Mobile Phone", "SMS" layout=column' },
  { said: "connect the queue to the worker", canvas: NOTIF, dsl: "#14 -> #8" },
  { said: "make the backend blue", canvas: NOTIF, dsl: "set #6 fill=blue" },
  { said: "delete the SMS queue", canvas: NOTIF, dsl: "- #14" },
  { said: "rename the worker to consumer", canvas: NOTIF, dsl: '= #8 text="Consumer"' },
  { said: "move the email box right of the backend", canvas: NOTIF, dsl: "mv #15 right=#6" },
  { said: "make the worker bigger", canvas: NOTIF, dsl: "scale #8 factor=1.4" },
  { said: "backend calls the worker", canvas: NOTIF, dsl: "#6 -> #8" },
  { said: "label the arrow from the backend to the notification system as triggers", canvas: NOTIF, dsl: '= #1~>#6 text="Triggers"' },
  { said: "add a cache between the backend and the worker", canvas: NOTIF, dsl: '+ "Cache"\n#6 -> "Cache" -> #8' },
  { said: "put a rate limiter before the worker", canvas: NOTIF, dsl: '+ "Rate Limiter"\n"Rate Limiter" -> #8' },
  { said: "remove the unnecessary arrows", canvas: NOTIF.concat("arrow #6 -> ?"), dsl: "strays" },
  { said: "bottlenecks in this design", canvas: NOTIF, dsl: "" },
  { said: "okay that sounds good let's move on", canvas: NOTIF, dsl: "" },
  { said: "undo that", canvas: NOTIF, dsl: "undo" },
  { said: "clean up the layout", canvas: NOTIF, dsl: "tidy" },
  { said: "make everything gray", canvas: NOTIF, dsl: "set all color=gray" },
  { said: "delete the email and the SMS queue", canvas: NOTIF, dsl: "- #15, #14" },
  { said: "the worker talks to a database and a cache", canvas: NOTIF, dsl: '+ "Database", "Cache"\n#8 -> "Database", "Cache"' },
  { said: "make a diamond called valid", canvas: EMPTY, dsl: '+ diamond "Valid"' },
  { said: "backend and worker both connect to the queue", canvas: NOTIF, dsl: "#6, #8 -> #14" },
  { said: "zoom to fit everything", canvas: NOTIF, dsl: "zoomfit" },
];

// Whole-diagram requests. Meaning is scored here; layout is scored in the browser with scripts/layout-scenario.md.
GOLD.push(
  { said: "let us design a notification system with a backend, email sms and push queues, and a worker", canvas: EMPTY, dsl: '+ "Backend", "Email Queue", "SMS Queue", "Push Queue", "Worker"\n"Backend" -> "Email Queue", "SMS Queue", "Push Queue"\n"Email Queue", "SMS Queue", "Push Queue" -> "Worker"' },
);
