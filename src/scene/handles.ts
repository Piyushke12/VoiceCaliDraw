import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

/** Elements that get a spoken number ("box 3"). Arrows and bound labels don't. */
export function isNameable(el: ExcalidrawElement): boolean {
  if (el.isDeleted) return false;
  if (isIconArt(el)) return false; // the drawing inside an icon is part of that icon, not a shape of its own
  if (el.type === "text") return !(el as { containerId?: string | null }).containerId;
  return ["rectangle", "ellipse", "diamond", "image", "frame", "freedraw", "embeddable"].includes(el.type);
}

/**
 * Stable, never-reused numbers for elements, so "box 3" keeps meaning the same
 * thing after other shapes are deleted. Seeded from `customData.handle`, which
 * is written onto elements we create so numbers survive export/import.
 */
export class HandleRegistry {
  constructor(
    public map: Record<string, number> = {},
    public next = 1,
  ) {}

  clone(): HandleRegistry {
    return new HandleRegistry({ ...this.map }, this.next);
  }

  get(id: string): number | undefined {
    return this.map[id];
  }

  assign(id: string): number {
    if (this.map[id] === undefined) this.map[id] = this.next++;
    return this.map[id];
  }

  /** Gives every nameable element a number. Returns true if anything changed. */
  sync(elements: readonly ExcalidrawElement[]): boolean {
    let changed = false;
    const used = new Set(Object.values(this.map));
    for (const el of elements) {
      if (!isNameable(el) || this.map[el.id] !== undefined) continue;
      const h = (el.customData as { handle?: unknown } | undefined)?.handle;
      if (typeof h === "number" && Number.isInteger(h) && h > 0 && !used.has(h)) {
        this.map[el.id] = h;
        this.next = Math.max(this.next, h + 1);
      } else {
        this.map[el.id] = this.next++;
      }
      used.add(this.map[el.id]);
      changed = true;
    }
    return changed;
  }

  toJSON() {
    return { map: this.map, next: this.next };
  }

  static fromJSON(data: { map?: Record<string, number>; next?: number } | undefined): HandleRegistry {
    return new HandleRegistry({ ...(data?.map ?? {}) }, data?.next ?? 1);
  }
}

/** Drawing elements of an icon (the box that hosts the icon is an ordinary, nameable rectangle). */
export function isIconArt(el: { customData?: unknown }): boolean {
  return !!(el.customData as { iconArt?: string } | undefined)?.iconArt;
}
