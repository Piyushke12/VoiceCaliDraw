// Picks an icon for a box label. A plain table lookup on the words of the label the model wrote (never on what the
// speaker said): no match means "keep the ordinary rectangle".

export interface IconMeta {
  label: string;
  keywords: string[];
}
export type IconIndex = Record<string, IconMeta>;

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** A word and, for plurals, its singular ("queues" → "queue"). */
const forms = (w: string): string[] => (w.length > 3 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w]);

/** Score needed to accept an icon: its own name, or a keyword that belongs to no other icon. */
const MIN_SCORE = 2;

export function matchIcon(label: string, index: IconIndex): string | null {
  const labelWords = words(label);
  if (!labelWords.length) return null;
  const joined = labelWords.join(" ");
  const keys = Object.keys(index);

  // The whole label is the icon's name: "Kafka", "Load balancer", "Server".
  for (const k of keys) if (words(index[k].label).join(" ") === joined || k === joined) return k;

  // How many icons list each word: a word only one icon lists is a specific signal, a shared one is weak.
  const listedBy = new Map<string, number>();
  for (const k of keys) for (const w of new Set([...index[k].keywords, k, ...words(index[k].label)])) listedBy.set(w, (listedBy.get(w) ?? 0) + 1);

  let best: { key: string; score: number } | null = null;
  labelWords.forEach((lw, pos) => {
    for (const f of forms(lw)) {
      for (const k of keys) {
        const names = new Set([k, ...words(index[k].label)]);
        const isName = names.has(f);
        if (!isName && !index[k].keywords.includes(f)) continue;
        // Later words win ties: "Cache Server" is a server that caches.
        const score = (isName ? 3 : 1) + 1 / (listedBy.get(f) ?? 1) + pos * 0.01;
        if (score >= MIN_SCORE && (!best || score > best.score)) best = { key: k, score };
      }
    }
  });
  return (best as { key: string } | null)?.key ?? null;
}
