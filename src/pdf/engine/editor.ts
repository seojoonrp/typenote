// Edits app text boxes and highlights in an open document and saves it. Used by the worker
// session and tests.
import * as mupdf from "mupdf";
import { createFontObjects, rewriteFontObjects, type FontKit } from "./fonts";
import { findSharedFonts, locateFreeText, readTextBoxes, removeFreeText, usedCodepoints, weightsUsed, writeFreeText } from "./freetext";
import { locateHighlight, readHighlights, removeHighlight, writeHighlight } from "./highlight";
import { newBoxId, type Highlight, type HighlightInput, type TextBox, type TextBoxInput, type Weight } from "./model";

export type SaveMode = "incremental" | "full";
export type PutResult = { box: TextBox; missing: string[]; pages: number[] };
export type PutHighlightResult = { highlight: Highlight; pages: number[] };

export class PdfEditor {
  /** Type0 font per weight, shared by every box of that weight (kept even when unused). */
  private fonts: Partial<Record<Weight, mupdf.PDFObject>>;
  /** glyph sets may have shrunk since the last subset (a box was deleted or edited) */
  private fontsStale = false;

  constructor(
    readonly doc: mupdf.PDFDocument,
    private loadKit: () => Promise<FontKit>,
  ) {
    this.fonts = findSharedFonts(doc);
  }

  textBoxes(): TextBox[] {
    return readTextBoxes(this.doc);
  }

  highlights(): Highlight[] {
    return readHighlights(this.doc);
  }

  /** Creates or updates (color, opacity, quads) a highlight, keeping its annotation object. */
  putHighlight(h: HighlightInput): PutHighlightResult {
    if (h.page < 0 || h.page >= this.doc.countPages()) throw new Error(`no page ${h.page}`);
    if (h.quads.length === 0) throw new Error("a highlight needs at least one quad");
    const pages = [h.page];
    let existing = locateHighlight(this.doc, h.id);
    if (existing && existing.page !== h.page) {
      removeHighlight(this.doc, existing);
      pages.push(existing.page);
      existing = undefined;
    }
    const annot = writeHighlight(this.doc, h, existing?.annot);
    return { highlight: { ...h, objNum: annot.asIndirect() }, pages };
  }

  /** Returns the page the highlight was on, or null if there is no such highlight. */
  deleteHighlight(id: string): number | null {
    const found = locateHighlight(this.doc, id);
    if (!found) return null;
    removeHighlight(this.doc, found);
    return found.page;
  }

  /** Creates or updates a box. Moving it to another page recreates it there under the same id. */
  async putTextBox(input: TextBoxInput): Promise<PutResult> {
    const kit = await this.loadKit();
    const box: TextBox = { ...input, id: input.id ?? newBoxId() };
    if (box.page < 0 || box.page >= this.doc.countPages()) throw new Error(`no page ${box.page}`);
    const pages = [box.page];
    let existing = locateFreeText(this.doc, box.id);
    if (existing && existing.page !== box.page) {
      removeFreeText(this.doc, existing);
      pages.push(existing.page);
      existing = undefined;
    }
    // the appearance stream only needs the font objects to exist: glyph ids come from the full
    // font (RETAIN_GIDS), and the subsets are brought up to date right after
    for (const w of weightsUsed(box)) {
      this.fonts[w] ??= createFontObjects(this.doc, kit, kit.faces[w], [...box.text].map((c) => c.codePointAt(0)!));
    }
    const { annot, missing } = writeFreeText(this.doc, kit.faces, this.fonts, box, existing?.annot);
    this.syncFonts(kit);
    this.fontsStale = true;
    return { box: { ...box, objNum: annot.asIndirect() }, missing, pages };
  }

  /** Returns the page the box was on, or null if there is no such box. */
  deleteTextBox(id: string): number | null {
    const found = locateFreeText(this.doc, id);
    if (!found) return null;
    removeFreeText(this.doc, found);
    this.fontsStale = true;
    return found.page;
  }

  /**
   * Incremental save; a full save when asked (drops dead objects such as old font subsets) or
   * when the file had to be repaired on open, since MuPDF cannot append to a repaired file.
   */
  async save(full = false): Promise<{ bytes: Uint8Array; mode: SaveMode }> {
    if (this.fontsStale) {
      this.syncFonts(await this.loadKit());
      this.fontsStale = false;
    }
    const mode: SaveMode = !full && !this.doc.wasRepaired() && this.doc.canBeSavedIncrementally() ? "incremental" : "full";
    const bytes = this.doc.saveToBuffer(mode === "incremental" ? "incremental,compress" : "garbage,compress").asUint8Array().slice();
    return { bytes, mode };
  }

  /** Re-subsets each shared font to exactly the characters used (no-op when unchanged). */
  private syncFonts(kit: FontKit) {
    const used = usedCodepoints(this.doc);
    for (const weight of ["regular", "semibold"] as const) {
      const font = this.fonts[weight];
      if (font && used[weight].size > 0) rewriteFontObjects(kit, font, kit.faces[weight], used[weight]);
    }
  }
}
