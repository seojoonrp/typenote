// Text box editing state: tool, default style, selection and the box being typed into.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DocStore } from "../doc/DocStore";
import type { Faces } from "../pdf/engine/faces";
import { HANGUL_TRACKING } from "../pdf/engine/layout";
import { newBoxId, type TextBox } from "../pdf/engine/model";
import { allBold, boldRanges, isBoldAt, normalizeBold, sameRanges, setBold, spliceBold, textChange, type Range } from "../pdf/engine/runs";
import { clampSize, DEFAULT_STYLE, newBoxOrigin, stepSize, type BoxStyle } from "./style";

export type Tool = "select" | "text" | "highlight";
/** The box being typed into (new or existing), not written to the document until committed. */
export type Draft = TextBox & { isNew: boolean; /** where the caret starts (default: the end) */ caret?: number };

/** Marks elements a pointerdown on which does not end typing (the editor, the attribute bars). */
export const KEEP_DRAFT_ATTR = "data-keep-draft";

const PREFS_KEY = "typenote.textTool";
type Prefs = { tool: Tool; style: BoxStyle };

function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Prefs | null;
    if (p && ["select", "text", "highlight"].includes(p.tool) && p.style?.size > 0) return p;
  } catch {
    // unreadable storage: defaults
  }
  return { tool: "text", style: DEFAULT_STYLE };
}

function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // not remembered; harmless
  }
}

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable);

const sameBox = (a: TextBox, b: TextBox) =>
  a.page === b.page &&
  a.x === b.x &&
  a.y === b.y &&
  a.text === b.text &&
  a.size === b.size &&
  a.weight === b.weight &&
  sameRanges(a.bold, b.bold) &&
  (a.tracking ?? 0) === (b.tracking ?? 0) &&
  a.color.every((v, i) => v === b.color[i]);

/**
 * Is a character typed at `at` bold, going by its neighbours: the character it replaces, else
 * the one before it on the line, else the one after, else the box's own weight.
 */
function boldForTyping(d: TextBox, ranges: Range[], at: number, replacing: number): boolean {
  const ch = (i: number) => (i >= 0 && i < d.text.length && d.text[i] !== "\n" ? i : -1);
  const near = replacing > 0 ? ch(at) : -1;
  const i = near >= 0 ? near : ch(at - 1) >= 0 ? at - 1 : ch(at);
  return i >= 0 ? isBoldAt(ranges, i) : d.weight === "semibold";
}

export type TextTool = ReturnType<typeof useTextTool>;

export function useTextTool(store: DocStore, faces: Faces | null, page: number) {
  const { textBoxes, doc } = useSyncExternalStore(store.subscribe, store.getState);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const setDraft = (d: Draft | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  /** the selection in the text being typed (start === end: the caret), as last reported: for re-rendering */
  const [editSel, setEditSelState] = useState({ start: 0, end: 0 });
  const editSelRef = useRef(editSel);
  /**
   * The editor's textarea. A shortcut reads the selection from it at that moment: the editor's
   * reports follow `selectionchange`, which can come after the next key.
   */
  const editorEl = useRef<HTMLTextAreaElement | null>(null);
  const bindEditor = useCallback((el: HTMLTextAreaElement | null) => {
    editorEl.current = el;
  }, []);
  const liveSel = () => {
    const t = editorEl.current;
    return t ? { start: t.selectionStart, end: t.selectionEnd } : editSelRef.current;
  };
  /**
   * Ctrl+B with nothing selected: what is typed next is bold (or not). It holds while typing goes
   * on from `at` (where the caret was left) and ends when the caret moves away.
   */
  const [typingBold, setTypingBoldState] = useState<boolean | null>(null);
  const typingRef = useRef<{ bold: boolean | null; at: number }>({ bold: null, at: -1 });
  const setTypingBold = (bold: boolean | null, at = -1) => {
    typingRef.current = { bold, at };
    setTypingBoldState(bold);
  };
  const resetEditing = () => {
    editSelRef.current = { start: 0, end: 0 };
    setEditSelState(editSelRef.current);
    setTypingBold(null);
  };

  const selected = textBoxes.find((b) => b.id === selectedId) ?? null;
  const find = useCallback((id: string) => store.getState().textBoxes.find((b) => b.id === id) ?? null, [store]);

  const updatePrefs = (p: Partial<Prefs>) =>
    setPrefs((old) => {
      const next = { ...old, ...p };
      savePrefs(next);
      return next;
    });

  /** Writes the draft (or deletes the box if it was emptied). Safe to call when not typing. */
  const commit = useCallback(() => {
    const d = draftRef.current;
    if (!d) return;
    draftRef.current = null;
    setDraftState(null);
    const { isNew: _isNew, caret: _caret, ...box } = d;
    const existing = find(box.id);
    if (box.text.trim() === "") {
      if (existing) void store.deleteTextBox(box.id);
      setSelectedId(null);
      return;
    }
    if (!existing || !sameBox(existing, box)) void store.putTextBox(box);
    // done with this box: nothing stays selected
    setSelectedId(null);
  }, [find, store]);

  const beginNew = (pageIndex: number, click: { x: number; y: number }) => {
    commit();
    if (!faces) return;
    const style = prefs.style;
    const origin = newBoxOrigin(click, faces[style.weight], style.size);
    setSelectedId(null);
    resetEditing();
    setDraft({ id: newBoxId(), page: pageIndex, ...origin, text: "", ...style, tracking: HANGUL_TRACKING, isNew: true });
  };

  /** Starts typing into a box, the caret at `caret` (a text offset) or at the end. */
  const beginEdit = (box: TextBox, caret?: number) => {
    if (draftRef.current?.id === box.id) return;
    commit();
    setSelectedId(box.id);
    resetEditing();
    // editing brings an older box to the current letter spacing
    setDraft({ ...box, tracking: HANGUL_TRACKING, isNew: false, caret });
  };

  /** The text being typed changed; `caret` is where the caret is now (the end of what was typed). */
  const setText = (text: string, caret: number) => {
    const d = draftRef.current;
    if (!d) return;
    const ranges = boldRanges(d);
    const ch = textChange(d.text, text, caret);
    // the pending weight applies to typing that continues where the caret was left
    const pending = ch.start + ch.removed === typingRef.current.at ? typingRef.current.bold : null;
    if (pending === null && typingRef.current.bold !== null) setTypingBold(null);
    const bold = pending ?? boldForTyping(d, ranges, ch.start, ch.removed);
    const next = spliceBold(ranges, ch.start, ch.removed, ch.inserted, bold);
    // the caret is expected here: the selection report that follows must not end the typing weight
    typingRef.current.at = caret;
    setDraft({ ...d, text, bold: undefined, ...normalizeBold(text, next, bold ? "semibold" : "regular") });
  };

  /** The editor reports its selection. Moving the caret elsewhere ends a pending Ctrl+B. */
  const setEditSelection = (start: number, end: number) => {
    const old = editSelRef.current;
    if (old.start !== start || old.end !== end) {
      editSelRef.current = { start, end };
      setEditSelState(editSelRef.current);
    }
    if (typingRef.current.bold !== null && (start !== end || start !== typingRef.current.at)) setTypingBold(null);
  };

  const select = (id: string | null) => {
    commit();
    setSelectedId(id);
  };

  /** Applies to the box being typed into, else the selected box, else the tool defaults. */
  const setStyle = (patch: Partial<BoxStyle>, merge?: string) => {
    const d = draftRef.current;
    if (d) setDraft({ ...d, ...patch });
    else if (selected) void store.putTextBox({ ...selected, ...patch }, { merge: merge && `${merge}:${selected.id}` });
    else updatePrefs({ style: { ...prefs.style, ...patch } });
  };
  const target: BoxStyle = draft ?? selected ?? prefs.style;

  /** What Ctrl+B / the B button acts on, and whether that is bold now. */
  const boldTarget = (): { kind: "range" | "typing" | "box" | "defaults"; bold: boolean } => {
    const d = draftRef.current;
    if (d) {
      const ranges = boldRanges(d);
      const { start, end } = liveSel();
      if (end > start) return { kind: "range", bold: allBold(d.text, ranges, start, end) };
      const pending = start === typingRef.current.at ? typingRef.current.bold : null;
      return { kind: "typing", bold: pending ?? boldForTyping(d, ranges, start, 0) };
    }
    if (selected) return { kind: "box", bold: allBold(selected.text, boldRanges(selected), 0, selected.text.length) };
    return { kind: "defaults", bold: prefs.style.weight === "semibold" };
  };
  /**
   * Selected characters: all bold unless they all are already, then none. Just a caret: what is
   * typed next. Not typing: the whole selected box by the same rule, else the tool defaults.
   */
  const toggleBold = () => {
    const { kind, bold } = boldTarget();
    const weight = bold ? "regular" : "semibold";
    const d = draftRef.current;
    if (kind === "range" && d) {
      const { start, end } = liveSel();
      const next = setBold(boldRanges(d), start, end, !bold, d.text.length);
      setTypingBold(null);
      setDraft({ ...d, bold: undefined, ...normalizeBold(d.text, next, d.weight) });
    } else if (kind === "typing" && d) {
      setTypingBold(!bold, liveSel().start);
      // an empty box takes the weight at once (it is what the box starts with)
      if (d.text === "") setDraft({ ...d, bold: undefined, weight });
    } else if (kind === "box" && selected) {
      void store.putTextBox({ ...selected, bold: undefined, weight });
    } else updatePrefs({ style: { ...prefs.style, weight } });
  };
  // read during render too: editSel, typingBold and draft changes re-render
  void editSel;
  void typingBold;
  const bold = boldTarget().bold;
  const stepSizeBy = (dir: 1 | -1) => setStyle({ size: clampSize(stepSize(target.size, dir)) }, "size");

  const moveTo = (box: TextBox, x: number, y: number) => void store.putTextBox({ ...box, x, y });
  const remove = (id: string) => {
    if (draftRef.current?.id === id) setDraft(null);
    setSelectedId(null);
    void store.deleteTextBox(id);
  };

  // leaving the page or the document ends typing and selection
  useEffect(() => {
    commit();
    setSelectedId(null);
  }, [page, doc?.info.docId, commit]);

  // a click anywhere outside the editor and the attribute bars ends typing
  useEffect(() => {
    if (!draft) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(`[${KEEP_DRAFT_ATTR}]`)) commit();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [draft, commit]);

  // keyboard: runs in the capture phase, before the viewer's page navigation
  const live = useRef({ selected, prefs, toggleBold, stepSizeBy, remove, beginEdit, select });
  live.current = { selected, prefs, toggleBold, stepSizeBy, remove, beginEdit, select };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const s = live.current;
      // style shortcuts work while typing too
      if (e.ctrlKey && !e.altKey) {
        if (e.code === "KeyB" && !e.shiftKey) {
          e.preventDefault();
          s.toggleBold();
        } else if (e.shiftKey && (e.code === "Period" || e.code === "Comma")) {
          e.preventDefault();
          s.stepSizeBy(e.code === "Period" ? 1 : -1);
        } else if (!isEditable(e.target) && (e.code === "KeyZ" || e.code === "KeyY")) {
          e.preventDefault();
          if (e.code === "KeyY" || e.shiftKey) void store.redo();
          else void store.undo();
        }
        return;
      }
      if (e.altKey || e.metaKey || isEditable(e.target)) return;
      if (!e.shiftKey && e.code === "KeyV") updatePrefs({ tool: "select" });
      else if (!e.shiftKey && e.code === "KeyT") updatePrefs({ tool: "text" });
      else if (!e.shiftKey && e.code === "KeyH") updatePrefs({ tool: "highlight" });
      else if (s.selected) {
        const box = s.selected;
        const step = e.shiftKey ? 10 : 1;
        const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (e.key in nudge) {
          e.preventDefault();
          const [dx, dy] = nudge[e.key]!;
          void store.putTextBox({ ...box, x: box.x + dx, y: box.y + dy }, { merge: `nudge:${box.id}` });
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          s.remove(box.id);
        } else if (e.key === "Enter") {
          e.preventDefault();
          s.beginEdit(box);
        } else if (e.key === "Escape") {
          e.preventDefault();
          s.select(null);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [store]); // reads the latest values through `live`

  return {
    tool: prefs.tool,
    setTool: (tool: Tool) => updatePrefs({ tool }),
    defaults: prefs.style,
    textBoxes,
    selected,
    draft,
    target,
    beginNew,
    beginEdit,
    setText,
    setEditSelection,
    bindEditor,
    commit,
    select,
    setStyle,
    bold,
    toggleBold,
    stepSizeBy,
    moveTo,
    remove,
  };
}
