// Text box geometry, shared by the appearance stream (worker) and the HTML overlay (main
// thread) so both place every glyph identically. No mupdf here.
// advance = hmtx (+ letter spacing after Hangul glyphs), no kerning;
// lineHeight = (ascender − descender + lineGap) / UPM × size.
import { trackingUnits, type Face, type Faces } from "./faces";
import { boldRanges, isBoldAt, type Styled } from "./runs";

/** padding around the text inside the box, pt */
export const PAD = 2;

/** Hangul letter spacing of new and re-edited boxes, in em (Latin, digits and symbols keep theirs) */
export const HANGUL_TRACKING = -0.015;

export type Line = {
  text: string;
  gids: number[];
  /** tracked[i]: gids[i] is a Hangul glyph, followed by `trackDelta` */
  tracked: boolean[];
  /** bold[i]: gids[i] is a SemiBold glyph (its id and advance come from that font) */
  bold: boolean[];
  /** how far each glyph moves the pen, pt (its letter spacing included) */
  advances: number[];
  width: number;
};

export type Layout = {
  lines: Line[];
  /** letter spacing after each Hangul glyph, font units (0 = none; the faces share their units per em) */
  trackDelta: number;
  width: number;
  height: number;
  lineHeight: number;
  /** from the box top (y-up in the appearance stream: height − this) */
  ascent: number;
  firstBaseline: number;
  missing: string[];
};

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** `faceAt(i)`: the face of the character at UTF-16 offset i of `text` (lines joined by one break). */
function layoutWith(text: string, size: number, tracking: number, metrics: Face, faceAt: (index: number) => Face): Layout {
  const { ttf } = metrics;
  const scale = size / ttf.unitsPerEm;
  const trackDelta = trackingUnits(metrics, tracking);
  const lineHeight = (ttf.hhea.ascender - ttf.hhea.descender + ttf.hhea.lineGap) * scale;
  const missing: string[] = [];
  let offset = 0;
  const lines = splitLines(text).map((line) => {
    const gids: number[] = [];
    const tracked: boolean[] = [];
    const bold: boolean[] = [];
    const advances: number[] = [];
    let units = 0;
    for (const ch of line) {
      const face = faceAt(offset);
      offset += ch.length;
      const gid = face.ttf.cmap.get(ch.codePointAt(0)!);
      if (gid === undefined && !missing.includes(ch)) missing.push(ch);
      const t = trackDelta !== 0 && gid !== undefined && face.hangul.has(gid);
      const adv = face.ttf.advance(gid ?? 0) + (t ? trackDelta : 0);
      gids.push(gid ?? 0);
      tracked.push(t);
      bold.push(face.weight === "semibold");
      advances.push(adv * scale);
      units += adv;
    }
    offset += 1; // the line break
    return { text: line, gids, tracked, bold, advances, width: units * scale };
  });
  const width = Math.max(0, ...lines.map((l) => l.width)) + 2 * PAD;
  const height = lines.length * lineHeight + 2 * PAD;
  const ascent = ttf.hhea.ascender * scale;
  return { lines, trackDelta, width, height, lineHeight, ascent, firstBaseline: height - PAD - ascent, missing };
}

/** Text in one face. */
export function layoutText(text: string, face: Face, size: number, tracking = 0): Layout {
  return layoutWith(text, size, tracking, face, () => face);
}

/** A box's text, its bold parts in SemiBold and the rest in Regular. */
export function layoutBox(box: Styled & { size: number; tracking?: number }, faces: Faces): Layout {
  if (!box.bold) return layoutText(box.text, faces[box.weight], box.size, box.tracking);
  const ranges = boldRanges(box);
  return layoutWith(box.text, box.size, box.tracking ?? 0, faces.regular, (i) => (isBoldAt(ranges, i) ? faces.semibold : faces.regular));
}

/**
 * Offset (UTF-16) in the box's text of the caret position nearest to (x, y), in pt from the box's
 * top-left: the line under y, the character boundary nearest to x.
 */
export function caretIndexAt(layout: Layout, x: number, y: number): number {
  const li = Math.max(0, Math.min(layout.lines.length - 1, Math.floor((y - PAD) / layout.lineHeight)));
  let offset = 0;
  for (let i = 0; i < li; i++) offset += layout.lines[i]!.text.length + 1;
  const line = layout.lines[li]!;
  const chars = [...line.text];
  let pos = PAD;
  for (let k = 0; k < chars.length; k++) {
    const w = line.advances[k]!;
    if (x < pos + w / 2) return offset;
    pos += w;
    offset += chars[k]!.length;
  }
  return offset;
}

/** Where the caret stands for a text offset: its line and x in pt from the box's left edge. */
export function caretPoint(layout: Layout, index: number): { line: number; x: number } {
  let start = 0;
  let li = 0;
  while (li < layout.lines.length - 1 && index > start + layout.lines[li]!.text.length) {
    start += layout.lines[li]!.text.length + 1;
    li++;
  }
  const line = layout.lines[li]!;
  const chars = [...line.text];
  let x = PAD;
  let offset = start;
  for (let k = 0; k < chars.length && offset < index; k++) {
    x += line.advances[k]!;
    offset += chars[k]!.length;
  }
  return { line: li, x };
}

/** The stretch of each line that a selection [start, end) covers, x in pt from the box's left edge. */
export function selectionSpans(layout: Layout, start: number, end: number): { line: number; x0: number; x1: number }[] {
  if (end <= start) return [];
  const a = caretPoint(layout, start);
  const b = caretPoint(layout, end);
  const out: { line: number; x0: number; x1: number }[] = [];
  for (let li = a.line; li <= b.line; li++) {
    const x0 = li === a.line ? a.x : PAD;
    // a selected line break shows as a little extra width at the end of its line
    const x1 = li === b.line ? b.x : PAD + layout.lines[li]!.width + layout.lineHeight * 0.25;
    if (x1 > x0) out.push({ line: li, x0, x1 });
  }
  return out;
}

const charKind = (ch: string | undefined) => (ch === undefined || ch === "\n" ? 0 : /\s/.test(ch) ? 1 : /[\p{L}\p{N}_]/u.test(ch) ? 2 : 3);

/** The word (or run of spaces or symbols) around a text offset, as [start, end). */
export function wordAt(text: string, index: number): [number, number] {
  let i = Math.max(0, Math.min(text.length, index));
  if (i > 0 && charKind(text[i]) === 0) i--;
  const k = charKind(text[i]);
  if (k === 0) return [index, index];
  let a = i;
  let b = i + 1;
  while (a > 0 && charKind(text[a - 1]) === k) a--;
  while (b < text.length && charKind(text[b]) === k) b++;
  return [a, b];
}

/** The line around a text offset, as [start, end) without its break. */
export function lineAt(text: string, index: number): [number, number] {
  const a = index <= 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1;
  const e = text.indexOf("\n", index);
  return [a, e < 0 ? text.length : e];
}

/** Characters Pretendard has no glyph for (they would show as an empty box). */
export function missingGlyphs(text: string, face: Face): string[] {
  const out: string[] = [];
  for (const ch of text) {
    if (ch === "\n" || ch === "\r") continue;
    if (!face.ttf.cmap.has(ch.codePointAt(0)!) && !out.includes(ch)) out.push(ch);
  }
  return out;
}
