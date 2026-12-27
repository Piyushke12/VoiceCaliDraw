import { matchIcon, type IconIndex } from "./match";

export type IconTone = "blue" | "green" | "orange" | "violet" | "red" | "teal" | "gray";

/** Card colours per tone: [icon stroke is baked into the svg] tint = card fill, border = card outline. */
export const TONES: Record<IconTone, { tint: string; border: string }> = {
  blue: { tint: "#e7f5ff", border: "#a5d8ff" },
  green: { tint: "#ebfbee", border: "#b2f2bb" },
  orange: { tint: "#fff4e6", border: "#ffd8a8" },
  violet: { tint: "#f3f0ff", border: "#d0bfff" },
  red: { tint: "#fff5f5", border: "#ffc9c9" },
  teal: { tint: "#e3fafc", border: "#99e9f2" },
  gray: { tint: "#f1f3f5", border: "#ced4da" },
};

/** One icon: a clean line drawing (svg) and the colour family its card uses. */
export interface IconArt {
  key: string;
  tone: IconTone;
  svg: string;
}

let index: IconIndex = {};
const art = new Map<string, IconArt>();

/** Loads the icon set served from /library. Until it has loaded (or if it is missing) every box stays a rectangle. */
export async function loadIcons(url = `${import.meta.env.BASE_URL}library/icons.json`): Promise<void> {
  try {
    const data = (await fetch(url).then((r) => r.json())) as Record<string, { label: string; color: IconTone; keywords: string[]; svg: string }>;
    index = {};
    art.clear();
    for (const [key, v] of Object.entries(data)) {
      index[key] = { label: v.label, keywords: v.keywords };
      art.set(key, { key, tone: v.color, svg: v.svg });
    }
  } catch {
    index = {};
    art.clear();
  }
}

/** For tests. */
export function setIcons(i: IconIndex, a: IconArt[] = []) {
  index = i;
  art.clear();
  for (const x of a) art.set(x.key, x);
}

export const iconFor = (label: string | undefined): IconArt | null => {
  if (!label) return null;
  const key = matchIcon(label, index);
  return key ? (art.get(key) ?? null) : null;
};
