// Hand-built FreeText (typewriter) annotations with our own appearance stream.
// Everything here edits raw PDF objects: never call PDFAnnotation setters + update() on these,
// MuPDF would replace the appearance stream with its own (Helv/Batang, no Pretendard).
import * as mupdf from "mupdf";
import { RES_NAME, WEIGHT_OF_RES, type Faces } from "./faces";
import { layoutBox, layoutText, PAD, splitLines, type Layout } from "./layout";
import { boldRanges, isBoldAt, normalizeBold, type Range } from "./runs";

export { layoutBox, layoutText, PAD, splitLines, type Layout };
import { NM_PREFIX, type RGB, type TextBox, type Weight } from "./model";

export const fmt = (n: number) => {
  const s = n.toFixed(4).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
};
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

/**
 * The text of a box. Glyph ids are per font, so a line that mixes weights switches font (Tf)
 * between its runs. `fallback`: the font set at the start when the box has no glyph at all.
 */
export function appearanceStream(layout: Layout, faces: Faces, size: number, color: RGB, fallback: Weight = "regular"): string {
  const first = layout.lines.find((l) => l.gids.length > 0);
  let weight: Weight = first ? (first.bold[0] ? "semibold" : "regular") : fallback;
  const ops = [
    "q",
    "BT",
    `/${RES_NAME[weight]} ${fmt(size)} Tf`,
    `${color.map(fmt).join(" ")} rg`,
    "0 Tc 100 Tz 0 Tr",
    `${fmt(PAD)} ${fmt(layout.firstBaseline)} Td`,
    `${fmt(layout.lineHeight)} TL`,
  ];
  // TJ numbers are thousandths of an em, positive pulls the next glyph left
  const adjust = fmt((-layout.trackDelta / faces.regular.ttf.unitsPerEm) * 1000);
  /** shows gids[from, to), all of one font */
  const show = (line: Layout["lines"][number], from: number, to: number) => {
    const gids = line.gids.slice(from, to);
    const tracked = line.tracked.slice(from, to);
    if (!tracked.includes(true)) {
      ops.push(`<${gids.map(hex4).join("")}> Tj`);
      return;
    }
    const parts: string[] = [];
    let run = "";
    gids.forEach((gid, k) => {
      run += hex4(gid);
      if (tracked[k]) {
        parts.push(`<${run}>`, adjust);
        run = "";
      }
    });
    if (run) parts.push(`<${run}>`);
    ops.push(`[${parts.join(" ")}] TJ`);
  };
  layout.lines.forEach((line, i) => {
    if (i > 0) ops.push("T*");
    let from = 0;
    while (from < line.gids.length) {
      let to = from + 1;
      while (to < line.gids.length && line.bold[to] === line.bold[from]) to++;
      const w: Weight = line.bold[from] ? "semibold" : "regular";
      if (w !== weight) {
        weight = w;
        ops.push(`/${RES_NAME[w]} ${fmt(size)} Tf`);
      }
      show(line, from, to);
      from = to;
    }
  });
  ops.push("ET", "Q");
  return ops.join("\n") + "\n";
}

export function pdfDate(d = new Date()): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.trunc(off / 60))}'${p(off % 60)}'`;
}

export function utf16beWithBOM(s: string): Uint8Array {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xfe;
  out[1] = 0xff;
  for (let i = 0; i < s.length; i++) {
    out[2 + 2 * i] = s.charCodeAt(i) >> 8;
    out[3 + 2 * i] = s.charCodeAt(i) & 0xff;
  }
  return out;
}

/**
 * Form matrix so that form space (y-up) lands upright in MuPDF page space (y-down):
 * concat(M, ctmLinear) == [1 0 0 -1 0 0]  =>  M = concat(flip, invert(ctmLinear)).
 */
export function uprightFormMatrix(pageCtm: mupdf.Matrix): mupdf.Matrix {
  const linear: mupdf.Matrix = [pageCtm[0], pageCtm[1], pageCtm[2], pageCtm[3], 0, 0];
  const m = mupdf.Matrix.concat([1, 0, 0, -1, 0, 0], mupdf.Matrix.invert(linear));
  return m.map((v) => Math.round(v)) as mupdf.Matrix;
}

const normalize = (r: mupdf.Rect): mupdf.Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

/** MuPDF page-space rect (y-down, rotation applied) <-> PDF user-space /Rect. */
export const pageRectToUser = (ctm: mupdf.Matrix, r: mupdf.Rect) => normalize(mupdf.Rect.transform(r, mupdf.Matrix.invert(ctm)));
export const userRectToPage = (ctm: mupdf.Matrix, r: mupdf.Rect) => normalize(mupdf.Rect.transform(r, ctm));

/** The /AP /N stream (picking /AS state if /N is a dict of states). */
export function normalAppearance(annot: mupdf.PDFObject): mupdf.PDFObject | null {
  const n = annot.get("AP", "N");
  if (n.isNull()) return null;
  if (n.isStream()) return n;
  const as = annot.get("AS");
  if (as.isName()) {
    const s = n.get(as.asName());
    if (s.isStream()) return s;
  }
  return null;
}

// --- model <-> objects ---------------------------------------------------------------------

const isAppFreeText = (a: mupdf.PDFObject) =>
  a.get("Subtype").isName() && a.get("Subtype").asName() === "FreeText" && a.get("NM").isString() && a.get("NM").asString().startsWith(NM_PREFIX);

/** Weight, size and color from /DA, e.g. "/PS 18 Tf 0.05 0.3 0.85 rg". */
export function parseDA(da: string): { weight: Weight; resName: string; size: number; color: RGB } | null {
  const font = /\/(\w+)\s+([\d.]+)\s+Tf/.exec(da);
  const rgb = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(da);
  const weight = font ? WEIGHT_OF_RES[font[1]!] : undefined;
  if (!font || !weight) return null;
  const color: RGB = rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : [0, 0, 0];
  return { weight, resName: font[1]!, size: Number(font[2]), color };
}

export type LocatedFreeText = { page: number; annot: mupdf.PDFObject };

/** App FreeText annotation refs by page, without loading pages. */
export function locateAppFreeTexts(doc: mupdf.PDFDocument): LocatedFreeText[] {
  const found: LocatedFreeText[] = [];
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    doc.findPage(i).get("Annots").forEach((a) => {
      if (isAppFreeText(a)) found.push({ page: i, annot: a });
    });
  }
  return found;
}

export function locateFreeText(doc: mupdf.PDFDocument, id: string): LocatedFreeText | undefined {
  return locateAppFreeTexts(doc).find((f) => f.annot.get("NM").asString() === id);
}

/** Private key holding a box's Hangul letter spacing (em), so a re-layout keeps it. */
const TRACKING_KEY = "TypenoteTracking";

/** Private key holding the SemiBold parts of a box that mixes weights: [start end start end …] in its text. */
const BOLD_KEY = "TypenoteBold";

function readBold(annot: mupdf.PDFObject): Range[] | undefined {
  const arr = annot.get(BOLD_KEY);
  if (!arr.isArray()) return undefined;
  const out: Range[] = [];
  for (let i = 0; i + 1 < arr.length; i += 2) out.push([Math.round(arr.get(i).asNumber()), Math.round(arr.get(i + 1).asNumber())]);
  return out;
}

/** Text, weight and bold parts of an app FreeText as stored (/Contents, /DA, the bold key). */
function readStyled(annot: mupdf.PDFObject, da: { weight: Weight }): { text: string; weight: Weight; bold?: Range[] } {
  const text = contentsText(annot);
  const bold = readBold(annot);
  if (!bold) return { text, weight: da.weight };
  return { text, ...normalizeBold(text, bold, da.weight) };
}

const contentsText = (annot: mupdf.PDFObject) => (annot.get("Contents").isString() ? annot.get("Contents").asString() : "").replace(/\r\n?/g, "\n");

/** All app text boxes, as the UI model. */
export function readTextBoxes(doc: mupdf.PDFDocument): TextBox[] {
  const boxes: TextBox[] = [];
  const ctms = new Map<number, mupdf.Matrix>();
  for (const { page, annot } of locateAppFreeTexts(doc)) {
    const da = parseDA(annot.get("DA").isString() ? annot.get("DA").asString() : "");
    if (!da) continue;
    let ctm = ctms.get(page);
    if (!ctm) {
      const p = doc.loadPage(page);
      ctm = p.getTransform();
      p.destroy();
      ctms.set(page, ctm);
    }
    const r = annot.get("Rect");
    const rect = userRectToPage(ctm, [0, 1, 2, 3].map((k) => r.get(k).asNumber()) as mupdf.Rect);
    const t = annot.get(TRACKING_KEY);
    // PDF reals come back as float32
    const tracking = t.isNumber() ? Math.round(t.asNumber() * 1e4) / 1e4 : 0;
    boxes.push({
      id: annot.get("NM").asString(),
      page,
      x: rect[0],
      y: rect[1],
      ...readStyled(annot, da),
      size: da.size,
      color: da.color,
      ...(tracking ? { tracking } : {}),
      objNum: annot.asIndirect(),
    });
  }
  return boxes;
}

/** Codepoints used per weight across all app text boxes. */
export function usedCodepoints(doc: mupdf.PDFDocument): Record<Weight, Set<number>> {
  const sets: Record<Weight, Set<number>> = { regular: new Set(), semibold: new Set() };
  for (const { annot } of locateAppFreeTexts(doc)) {
    const da = parseDA(annot.get("DA").isString() ? annot.get("DA").asString() : "");
    if (!da) continue;
    const styled = readStyled(annot, da);
    const ranges = boldRanges(styled);
    let i = 0;
    for (const ch of styled.text) {
      if (ch !== "\n") sets[isBoldAt(ranges, i) ? "semibold" : "regular"].add(ch.codePointAt(0)!);
      i += ch.length;
    }
  }
  return sets;
}

/** Shared Type0 font refs already used by app text boxes, keyed by weight. */
export function findSharedFonts(doc: mupdf.PDFDocument): Partial<Record<Weight, mupdf.PDFObject>> {
  const out: Partial<Record<Weight, mupdf.PDFObject>> = {};
  for (const { annot } of locateAppFreeTexts(doc)) {
    const fonts = normalAppearance(annot)?.get("Resources", "Font");
    if (!fonts?.isDictionary()) continue;
    for (const weight of ["regular", "semibold"] as const) {
      const font = fonts.get(RES_NAME[weight]);
      if (font.isIndirect()) out[weight] ??= font;
    }
  }
  return out;
}

/** The weights a box draws with (its own weight when it has no text). */
export function weightsUsed(box: { text: string; weight: Weight; bold?: Range[] }): Weight[] {
  if (!box.bold) return [box.weight];
  const ranges = boldRanges(box);
  const out = new Set<Weight>();
  for (let i = 0; i < box.text.length; i++) if (box.text[i] !== "\n") out.add(isBoldAt(ranges, i) ? "semibold" : "regular");
  return out.size ? [...out] : [box.weight];
}

/**
 * Creates the box (when `existing` is undefined) or rewrites an existing one in place, keeping
 * its annotation and appearance object numbers. The box must live on `existing`'s page.
 */
export function writeFreeText(
  doc: mupdf.PDFDocument,
  faces: Faces,
  /** the shared Type0 font of each weight the box uses */
  fonts: Partial<Record<Weight, mupdf.PDFObject>>,
  input: TextBox,
  existing?: mupdf.PDFObject,
): { annot: mupdf.PDFObject; missing: string[] } {
  const box: TextBox = { ...input, bold: undefined, ...normalizeBold(input.text, boldRanges(input), input.weight) };
  const tracking = box.tracking ?? 0;
  const layout = layoutBox(box, faces);
  const used = weightsUsed(box);
  const fontRes: Record<string, mupdf.PDFObject> = {};
  for (const w of used) {
    if (!fonts[w]) throw new Error(`no ${w} font object`);
    fontRes[RES_NAME[w]] = fonts[w];
  }
  const bold = box.bold?.flat();
  const page = doc.loadPage(box.page);
  const ctm = page.getTransform();
  const pageObj = page.getObject();
  page.destroy();
  const rotate = pageObj.getInheritable("Rotate");
  const rotation = rotate.isNull() ? 0 : ((rotate.asNumber() % 360) + 360) % 360;
  const rect = pageRectToUser(ctm, [box.x, box.y, box.x + layout.width, box.y + layout.height]);
  const matrix = uprightFormMatrix(ctm);
  const content = appearanceStream(layout, faces, box.size, box.color, box.weight);
  const formDict = {
    BBox: [0, 0, layout.width, layout.height],
    Matrix: matrix,
    Resources: { Font: fontRes },
  };
  const da = `/${RES_NAME[box.weight]} ${fmt(box.size)} Tf ${box.color.map(fmt).join(" ")} rg`;
  const contents = doc.newByteString(utf16beWithBOM(splitLines(box.text).join("\r")));
  const now = pdfDate();

  if (existing) {
    const form = existing.get("AP", "N");
    form.writeStream(content);
    for (const [k, v] of Object.entries(formDict)) form.put(k, v);
    existing.put("Rect", rect);
    existing.put("Contents", contents);
    existing.put("DA", `(${da})`);
    existing.put("M", `(${now})`);
    if (rotation) existing.put("Rotate", rotation);
    else existing.delete("Rotate");
    if (tracking) existing.put(TRACKING_KEY, tracking);
    else existing.delete(TRACKING_KEY);
    if (bold) existing.put(BOLD_KEY, bold);
    else existing.delete(BOLD_KEY);
    return { annot: existing, missing: layout.missing };
  }

  const form = doc.addStream(content, { Type: "XObject", Subtype: "Form", ...formDict });
  const dict: Record<string, unknown> = {
    Type: "Annot",
    Subtype: "FreeText",
    Rect: rect,
    F: 4,
    IT: "FreeTextTypeWriter",
    Contents: contents,
    DA: `(${da})`,
    NM: `(${box.id})`,
    M: `(${now})`,
    CreationDate: `(${now})`,
    BS: { W: 0 },
    P: pageObj,
    AP: { N: form },
  };
  if (rotation) dict.Rotate = rotation;
  if (tracking) dict[TRACKING_KEY] = tracking;
  if (bold) dict[BOLD_KEY] = bold;
  const annot = doc.addObject(dict);
  let annots = pageObj.get("Annots");
  if (annots.isNull()) {
    pageObj.put("Annots", doc.newArray());
    annots = pageObj.get("Annots");
  }
  annots.push(annot);
  return { annot, missing: layout.missing };
}

/** Removes the box from its page and frees its annotation and appearance objects. */
export function removeFreeText(doc: mupdf.PDFDocument, { page, annot }: LocatedFreeText) {
  const annots = doc.findPage(page).get("Annots");
  const num = annot.asIndirect();
  for (let i = annots.length - 1; i >= 0; i--) {
    if (annots.get(i).asIndirect() === num) annots.delete(i);
  }
  const ap = annot.get("AP", "N");
  if (ap.isIndirect()) doc.deleteObject(ap.asIndirect());
  doc.deleteObject(num);
}
