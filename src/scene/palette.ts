import type { ColorName } from "../nlu/types";

/** Excalidraw's open-color palette: light shades for fills, strong shades for strokes. */
export const PALETTE: Record<ColorName, { fill: string; stroke: string }> = {
  red: { fill: "#ffc9c9", stroke: "#e03131" },
  pink: { fill: "#fcc2d7", stroke: "#c2255c" },
  purple: { fill: "#d0bfff", stroke: "#6741d9" },
  blue: { fill: "#a5d8ff", stroke: "#1971c2" },
  teal: { fill: "#96f2d7", stroke: "#0c8599" },
  green: { fill: "#b2f2bb", stroke: "#2f9e44" },
  yellow: { fill: "#ffec99", stroke: "#f08c00" },
  orange: { fill: "#ffd8a8", stroke: "#e8590c" },
  gray: { fill: "#e9ecef", stroke: "#868e96" },
  black: { fill: "#343a40", stroke: "#1e1e1e" },
  white: { fill: "#ffffff", stroke: "#ffffff" },
};
