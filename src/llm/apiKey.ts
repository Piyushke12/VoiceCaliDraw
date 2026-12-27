// The user's own Gemini key, kept only in this browser (localStorage). It is never sent anywhere except to Google,
// from this page. When it is set, requests go straight from the browser to Gemini; otherwise they go to /api/intent
// on the dev server (which uses GEMINI_API_KEY from .env.local).
const STORE = "vc.geminiKey";

const read = (): string => {
  try {
    return localStorage.getItem(STORE)?.trim() ?? "";
  } catch {
    return "";
  }
};

export const getApiKey = (): string => read();
export const hasApiKey = (): boolean => !!read();

export function setApiKey(key: string): void {
  const k = key.trim();
  try {
    if (k) localStorage.setItem(STORE, k);
    else localStorage.removeItem(STORE);
  } catch {
    /* storage blocked: the key just won't persist */
  }
}

export const clearApiKey = (): void => setApiKey("");

/** "AIza…x7Qk": enough to recognise the key, not enough to use it. */
export const maskKey = (k: string): string => (k.length > 10 ? `${k.slice(0, 4)}…${k.slice(-4)}` : "••••");

/** A Google AI Studio key looks like AIza + 35 URL-safe characters; anything else is almost certainly a paste mistake. */
export const looksLikeKey = (k: string): boolean => /^AIza[0-9A-Za-z_-]{30,}$/.test(k.trim());
