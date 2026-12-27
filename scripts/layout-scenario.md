# Layout scenario (run in the browser, on a scratch origin)

Measures how tidy the diagram stays while it is built step by step. Use `http://[::1]:5173/`, which has its own
empty canvas, so your real drawing at `http://localhost:5173/` is never touched.

Paste into the DevTools console (the dev build exposes `window.__vc`):

```js
const q = await import('/src/scene/quality.ts');
const g = () => window.__vc.api.getSceneElements();
window.__vc.api.updateScene({ elements: [] });
for (const s of [
  "add a box called Client", "add a box called Backend", "connect client to backend",
  "add a box called Queue SMS", "add a box called Queue Email", "add a box called Queue Push",
  "connect backend to queue sms", "connect backend to queue email", "connect backend to queue push",
  "add a box called Worker", "connect queue sms to worker", "connect queue email to worker", "connect queue push to worker",
]) { await window.__vc.run(s); await new Promise(r => setTimeout(r, 500)); console.log(s, '=>', q.describeQuality(q.measureLayout(g()))); }
```

Result history: before the `untangle` step this ended at 28/100 (6 arrows running through boxes); after it every step is 100/100.
