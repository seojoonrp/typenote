// Bold parts inside a text box. Pure: the worker, the overlay and the editor all use it.
//
// A box is one weight (`weight`) unless it has `bold` ranges: then the characters inside them
// are SemiBold and the rest Regular. Ranges are [start, end) in UTF-16 units of the box's text
// (lines joined by "\n"). A box is stored with ranges only when it really mixes both weights.
import type { Weight } from "./model";

export type Range = [number, number];
export type Styled = { text: string; weight: Weight; bold?: Range[] };

/** Sorted, merged, clipped to the text; empty ranges dropped. */
export function tidyRanges(ranges: Range[], length: number): Range[] {
  const sorted = ranges
    .map(([a, b]): Range => [Math.max(0, Math.min(length, a)), Math.max(0, Math.min(length, b))])
    .filter(([a, b]) => b > a)
    .sort((p, q) => p[0] - q[0]);
  const out: Range[] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The SemiBold parts of a box: its ranges, or all or none of it by its weight. */
export function boldRanges(s: Styled): Range[] {
  if (s.bold) return tidyRanges(s.bold, s.text.length);
  return s.weight === "semibold" && s.text.length > 0 ? [[0, s.text.length]] : [];
}

export const isBoldAt = (ranges: Range[], i: number) => ranges.some(([a, b]) => a <= i && i < b);

const isBreak = (ch: string | undefined) => ch === "\n" || ch === "\r";

/** Every character in [start, end) is bold, line breaks aside. False when there is none. */
export function allBold(text: string, ranges: Range[], start: number, end: number): boolean {
  let any = false;
  for (let i = Math.max(0, start); i < Math.min(text.length, end); i++) {
    if (isBreak(text[i])) continue;
    if (!isBoldAt(ranges, i)) return false;
    any = true;
  }
  return any;
}

/** The ranges with [start, end) made bold (`on`) or not. */
export function setBold(ranges: Range[], start: number, end: number, on: boolean, length = Infinity): Range[] {
  if (end <= start) return ranges;
  if (on) return tidyRanges([...ranges, [start, end]], length);
  const out: Range[] = [];
  for (const [a, b] of ranges) {
    if (a < start) out.push([a, Math.min(b, start)]);
    if (b > end) out.push([Math.max(a, end), b]);
  }
  return tidyRanges(out, length);
}

/** The ranges after `removed` units at `start` were replaced by `inserted` units, bold (`on`) or not. */
export function spliceBold(ranges: Range[], start: number, removed: number, inserted: number, on: boolean): Range[] {
  const end = start + removed;
  const shift = inserted - removed;
  const out: Range[] = [];
  for (const [a, b] of ranges) {
    if (a < start) out.push([a, Math.min(b, start)]);
    if (b > end) out.push([Math.max(a, end) + shift, b + shift]);
  }
  if (on && inserted > 0) out.push([start, start + inserted]);
  return tidyRanges(out, Infinity);
}

/**
 * How to store a text with these bold ranges: one weight when all of it (line breaks aside) is
 * bold or none is, else Regular with the ranges. Text without characters keeps `fallback`.
 */
export function normalizeBold(text: string, ranges: Range[], fallback: Weight): { weight: Weight; bold?: Range[] } {
  const tidy = tidyRanges(ranges, text.length);
  let bold = 0;
  let chars = 0;
  for (let i = 0; i < text.length; i++) {
    if (isBreak(text[i])) continue;
    chars++;
    if (isBoldAt(tidy, i)) bold++;
  }
  if (chars === 0) return { weight: fallback };
  if (bold === chars) return { weight: "semibold" };
  if (bold === 0) return { weight: "regular" };
  return { weight: "regular", bold: tidy };
}

export const sameRanges = (a: Range[] | undefined, b: Range[] | undefined) =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((r, i) => r[0] === b![i]![0] && r[1] === b![i]![1]);

/**
 * What a typed change did: `next` is `prev` with [start, start + removed) replaced by `inserted`
 * units. `caret` is where the caret is afterwards (the end of what was typed), which settles
 * the position when the neighbours are the same character.
 */
export function textChange(prev: string, next: string, caret: number): { start: number; removed: number; inserted: number } {
  const maxSuffix = Math.min(prev.length, next.length, Math.max(0, next.length - caret));
  let suffix = 0;
  while (suffix < maxSuffix && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  const maxPrefix = Math.min(prev.length, next.length) - suffix;
  let start = 0;
  while (start < maxPrefix && prev[start] === next[start]) start++;
  return { start, removed: prev.length - suffix - start, inserted: next.length - suffix - start };
}

/** The text in runs of one weight each, in order (line breaks stay inside the runs). */
export function boldRuns(text: string, ranges: Range[]): { text: string; start: number; bold: boolean }[] {
  const out: { text: string; start: number; bold: boolean }[] = [];
  let at = 0;
  for (const [a, b] of tidyRanges(ranges, text.length)) {
    if (a > at) out.push({ text: text.slice(at, a), start: at, bold: false });
    out.push({ text: text.slice(a, b), start: a, bold: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), start: at, bold: false });
  return out;
}
