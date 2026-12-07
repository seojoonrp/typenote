// The five swatches of each attribute bar. They can be changed (pick a swatch, then the color
// wheel) and are remembered; every window of the app shares them through localStorage.
import { useSyncExternalStore } from "react";
import type { RGB } from "../pdf/engine/model";
import { HIGHLIGHT_COLORS } from "./highlightStyle";
import { COLOR_PRESETS } from "./style";

export type PaletteKind = "text" | "highlight";
type Palettes = Record<PaletteKind, RGB[]>;

const KEY = "typenote.palette";
export const PALETTE_SIZE = 5;

const defaults = (): Palettes => ({ text: COLOR_PRESETS.map((p) => p.color), highlight: HIGHLIGHT_COLORS.map((p) => p.color) });

const isColor = (c: unknown): c is RGB => Array.isArray(c) && c.length === 3 && c.every((v) => typeof v === "number" && v >= 0 && v <= 1);

/** The stored swatches; a missing or damaged list falls back to the built-in colors. */
export function parsePalettes(json: string | null): Palettes {
  const out = defaults();
  try {
    const p = JSON.parse(json ?? "null") as Partial<Record<PaletteKind, unknown>> | null;
    for (const kind of ["text", "highlight"] as const) {
      const list = p?.[kind];
      if (Array.isArray(list) && list.length === PALETTE_SIZE && list.every(isColor)) out[kind] = list;
    }
  } catch {
    // unreadable: the built-in colors
  }
  return out;
}

function load(): Palettes {
  try {
    return parsePalettes(localStorage.getItem(KEY));
  } catch {
    return defaults();
  }
}

let state: Palettes = typeof localStorage === "undefined" ? defaults() : load();
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};

// another window changed a swatch
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    state = load();
    notify();
  });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function setPaletteColor(kind: PaletteKind, index: number, color: RGB) {
  if (index < 0 || index >= PALETTE_SIZE) return;
  state = { ...state, [kind]: state[kind].map((c, i) => (i === index ? color : c)) };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // not remembered; harmless
  }
  notify();
}

export function usePalette(kind: PaletteKind): RGB[] {
  return useSyncExternalStore(subscribe, () => state[kind]);
}
