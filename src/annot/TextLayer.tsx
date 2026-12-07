// HTML overlay for the app's text boxes on the current page: shows them (the base bitmap hides
// them), selects, drags, and edits them in an editor laid out exactly like the appearance stream.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import type { Face, Faces } from "../pdf/engine/faces";
import { caretIndexAt, caretPoint, layoutBox, lineAt, missingGlyphs, PAD, selectionSpans, wordAt } from "../pdf/engine/layout";
import type { TextBox } from "../pdf/engine/model";
import { boldRanges, boldRuns, type Styled } from "../pdf/engine/runs";
import type { PageView } from "../viewer/Viewer";
import { AttributeBar } from "./AttributeBar";
import { textCss } from "./style";
import { KEEP_DRAFT_ATTR, type Draft, type TextTool } from "./useTextTool";

const DRAG_THRESHOLD_PX = 3;
const BAR_HEIGHT_PX = 40;
/** room between a floating bar and what it belongs to */
const BAR_GAP_PX = 10;

type Props = {
  view: PageView;
  tt: TextTool;
  faces: Faces;
  /** select tool, press on no box (a drag selects page text, a click a highlight) */
  onBackgroundPress?: (e: ReactPointerEvent<HTMLDivElement>, pt: { x: number; y: number }, toPage: (clientX: number, clientY: number) => { x: number; y: number }) => void;
  /** select tool, double-click on no box (selects the word under it) */
  onBackgroundDoubleClick?: (pt: { x: number; y: number }) => void;
  /** is there page text at this point (the select tool shows an I-beam there) */
  overText?: (x: number, y: number) => boolean;
};
type Drag = { id: string; dx: number; dy: number };

export function TextLayer({ view, tt, faces, onBackgroundPress, onBackgroundDoubleClick, overText }: Props) {
  const { page, scale } = view;
  const layerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const { bindEditor: bindTool } = tt;
  /** the editor's textarea: here for giving the focus back, in the tool for reading the selection */
  const bindEditor = useCallback(
    (t: HTMLTextAreaElement | null) => {
      editorRef.current = t;
      bindTool(t);
    },
    [bindTool],
  );
  const boxes = tt.textBoxes.filter((b) => b.page === page);
  const draft = tt.draft?.page === page ? tt.draft : null;

  /** client px -> page pt, also correct while a zoom gesture scales the page with CSS */
  const toPage = (clientX: number, clientY: number) => {
    const el = layerRef.current!;
    const r = el.getBoundingClientRect();
    const css = r.width / el.offsetWidth;
    return { x: (clientX - r.left) / css / scale, y: (clientY - r.top) / css / scale };
  };

  const onLayerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (tt.tool === "text") tt.beginNew(page, toPage(e.clientX, e.clientY));
    else {
      tt.select(null);
      onBackgroundPress?.(e, toPage(e.clientX, e.clientY), toPage);
    }
  };

  /** The caret offset in `box`'s text nearest to a point on the page. */
  const caretAt = (box: TextBox, p: { x: number; y: number }) => caretIndexAt(layoutBox(box, faces), p.x - box.x, p.y - box.y);

  /**
   * Press on a box: select it and drag to move. A click without moving starts typing in the text
   * tool, with the caret where it was clicked; on the box's edge (`moveOnly`) it only selects.
   */
  const onBoxDown = (box: TextBox, moveOnly = false) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    tt.select(box.id);
    const el = e.currentTarget;
    const start = toPage(e.clientX, e.clientY);
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    let delta = { dx: 0, dy: 0 };
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD_PX) return;
      moved = true;
      const p = toPage(ev.clientX, ev.clientY);
      delta = { dx: p.x - start.x, dy: p.y - start.y };
      setDrag({ id: box.id, ...delta });
    };
    const end = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      setDrag(null);
      if (moved && ev.type === "pointerup") tt.moveTo(box, box.x + delta.dx, box.y + delta.dy);
      else if (!moved && tt.tool === "text" && !moveOnly) tt.beginEdit(box, caretAt(box, start));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const barBox: TextBox | null = draft ?? (tt.selected?.page === page && !drag ? tt.selected : null);
  const barLayout = barBox && layoutBox(barBox, faces);
  let barTop = 0;
  let barAbove = true;
  if (barBox && barLayout) {
    barTop = barBox.y * scale - BAR_HEIGHT_PX - BAR_GAP_PX;
    if (barTop < 0) {
      barTop = (barBox.y + barLayout.height) * scale + BAR_GAP_PX;
      barAbove = false;
    }
  }

  return (
    <div
      ref={layerRef}
      className={`text-layer tool-${tt.tool}`}
      onPointerDown={onLayerDown}
      onPointerMove={(e) => {
        if (tt.tool !== "select" || e.buttons) return;
        const p = toPage(e.clientX, e.clientY);
        e.currentTarget.style.cursor = overText?.(p.x, p.y) ? "text" : "";
      }}
      onDoubleClick={(e) => tt.tool === "select" && onBackgroundDoubleClick?.(toPage(e.clientX, e.clientY))}
      // no focus change or text selection from clicks on the page (the editor places its caret itself)
      onMouseDown={(e) => !(e.target instanceof HTMLTextAreaElement) && e.preventDefault()}
    >
      {boxes.map((box) =>
        box.id === draft?.id ? null : (
          <BoxView
            key={box.id}
            box={box}
            faces={faces}
            scale={scale}
            selected={box.id === tt.selected?.id}
            offset={drag?.id === box.id ? drag : null}
            onPointerDown={onBoxDown(box)}
            onEdgeDown={onBoxDown(box, true)}
            onDoubleClick={(e) => tt.beginEdit(box, caretAt(box, toPage(e.clientX, e.clientY)))}
          />
        ),
      )}
      {draft && <BoxEditor ref={bindEditor} draft={draft} faces={faces} scale={scale} onText={tt.setText} onSelect={tt.setEditSelection} onCommit={tt.commit} />}
      {barBox && (
        <AttributeBar
          className="floating"
          style={{ left: Math.max(0, barBox.x * scale), top: barTop }}
          listUp={barAbove}
          value={barBox}
          onChange={tt.setStyle}
          onStepSize={tt.stepSizeBy}
          bold={tt.bold}
          onToggleBold={tt.toggleBold}
          onDelete={() => tt.remove(barBox.id)}
          onDone={() => editorRef.current?.focus()}
        />
      )}
    </div>
  );
}

type BoxViewProps = {
  box: TextBox;
  faces: Faces;
  scale: number;
  selected: boolean;
  offset: { dx: number; dy: number } | null;
  onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void;
  /** on the box's outline: move only (in the text tool the inside is for typing) */
  onEdgeDown(e: ReactPointerEvent<HTMLDivElement>): void;
  onDoubleClick(e: ReactMouseEvent): void;
};

const EDGES = ["top", "right", "bottom", "left"] as const;

function BoxView({ box, faces, scale, selected, offset, onPointerDown, onEdgeDown, onDoubleClick }: BoxViewProps) {
  const layout = useMemo(() => layoutBox(box, faces), [box, faces]);
  return (
    <div
      className={`tbox${selected ? " selected" : ""}`}
      data-box-id={box.id}
      style={{
        left: (box.x + (offset?.dx ?? 0)) * scale,
        top: (box.y + (offset?.dy ?? 0)) * scale,
        width: layout.width * scale,
        height: layout.height * scale,
        ...textCss(layout, box, scale),
      }}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick(e);
      }}
    >
      <StyledText box={box} faces={faces} />
      {EDGES.map((edge) => (
        <div key={edge} className={`tbox-edge ${edge}`} onPointerDown={onEdgeDown} onDoubleClick={(e) => e.stopPropagation()} />
      ))}
    </div>
  );
}

/**
 * A box's text: one weight (set on the box itself), or a span per run when it mixes weights.
 * Each run uses its own font file, as in the appearance stream.
 */
function StyledText({ box, faces }: { box: Styled; faces: Faces }) {
  if (!box.bold) return <>{withNotdef(box.text, faces[box.weight])}</>;
  return (
    <>
      {boldRuns(box.text, boldRanges(box)).map((run) => (
        <span key={run.start} style={{ fontWeight: run.bold ? 600 : 400 }}>
          {withNotdef(run.text, faces[run.bold ? "semibold" : "regular"])}
        </span>
      ))}
    </>
  );
}

/**
 * Characters Pretendard lacks are written as its .notdef glyph (an empty box, 1em wide) in the
 * PDF; show the same instead of whatever system font the browser would fall back to.
 */
function withNotdef(text: string, face: Face) {
  if (missingGlyphs(text, face).length === 0) return text;
  return [...text].map((ch, i) =>
    ch === "\n" || face.ttf.cmap.has(ch.codePointAt(0)!) ? (
      ch
    ) : (
      <span key={i} className="notdef">
        □
      </span>
    ),
  );
}

type EditorProps = {
  ref: Ref<HTMLTextAreaElement>;
  draft: Draft;
  faces: Faces;
  scale: number;
  onText(text: string, caret: number): void;
  onSelect(start: number, end: number): void;
  onCommit(): void;
};

type EditSel = { start: number; end: number; backward: boolean };

/**
 * The box being typed into. A textarea takes the keys (so the IME works as in any text field)
 * but shows nothing: a textarea has one font, and a box may mix two with different advances.
 * The text, the selection and the caret are drawn under it from the engine's layout, and clicks
 * place the caret by that layout too.
 */
function BoxEditor({ ref, draft, faces, scale, onText, onSelect, onCommit }: EditorProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const layout = layoutBox(draft, faces);
  const missing = missingGlyphs(draft.text, faces.regular);
  const [sel, setSel] = useState<EditSel>({ start: 0, end: 0, backward: false });
  const [focused, setFocused] = useState(true);
  /** where the syllable being composed by the IME starts */
  const [composing, setComposing] = useState<number | null>(null);
  const live = useRef({ onSelect, layout, text: draft.text, scale, composing });
  live.current = { onSelect, layout, text: draft.text, scale, composing };

  /** Takes the textarea's selection (the only place it lives) for drawing and for Ctrl+B. */
  const readSel = () => {
    const t = own.current;
    if (!t) return;
    const next = { start: t.selectionStart, end: t.selectionEnd, backward: t.selectionDirection === "backward" };
    setSel((old) => (old.start === next.start && old.end === next.end && old.backward === next.backward ? old : next));
    live.current.onSelect(next.start, next.end);
  };

  useLayoutEffect(() => {
    const t = own.current!;
    t.focus({ preventScroll: true });
    const at = Math.min(draft.caret ?? t.value.length, t.value.length);
    t.setSelectionRange(at, at);
    readSel();
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once per box: the caret moves by itself afterwards

  // arrow keys, Home/End, select all…: the textarea moves its selection, we follow
  useEffect(() => {
    const onChange = () => {
      if (document.activeElement === own.current) readSel();
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- readSel reads through refs

  /** The text offset under a point of the window. */
  const indexAt = (clientX: number, clientY: number) => {
    const t = own.current!;
    const r = t.getBoundingClientRect();
    const css = r.width / t.offsetWidth; // a zoom gesture scales the page with CSS
    const s = live.current.scale;
    return caretIndexAt(live.current.layout, (clientX - r.left) / css / s, (clientY - r.top) / css / s);
  };

  /**
   * Click: caret. Drag: selection. Double and triple click (and dragging on from them): words and
   * lines. Shift extends. The textarea would do all this by its own single-font metrics.
   */
  const onMouseDown = (e: ReactMouseEvent<HTMLTextAreaElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const t = e.currentTarget;
    if (live.current.composing !== null) t.blur(); // ends the composition, keeping its text
    t.focus({ preventScroll: true });
    const unit = e.detail >= 3 ? lineAt : e.detail === 2 ? wordAt : (_text: string, i: number): [number, number] => [i, i];
    const at = indexAt(e.clientX, e.clientY);
    const from = t.selectionDirection === "backward" ? t.selectionEnd : t.selectionStart;
    const anchor: [number, number] = e.shiftKey ? [from, from] : unit(live.current.text, at);
    const extend = (to: number) => {
      const [a, b] = unit(live.current.text, to);
      t.setSelectionRange(Math.min(anchor[0], a), Math.max(anchor[1], b), a < anchor[0] ? "backward" : "forward");
      readSel();
    };
    extend(at);
    const move = (ev: MouseEvent) => extend(indexAt(ev.clientX, ev.clientY));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // 1em of extra room so the caret and the character being composed never scroll the field
  const slack = draft.size;
  const lineTop = (line: number) => (PAD + line * layout.lineHeight) * scale;
  const caret = caretPoint(layout, sel.backward ? sel.start : sel.end);
  const composed = composing !== null && sel.end > composing ? selectionSpans(layout, composing, sel.end) : [];
  return (
    <>
      <div
        className="tbox-rich"
        aria-hidden
        style={{
          left: draft.x * scale,
          top: draft.y * scale,
          width: layout.width * scale,
          height: layout.height * scale,
          ...textCss(layout, draft, scale),
        }}
      >
        {selectionSpans(layout, sel.start, sel.end).map((s) => (
          <div key={s.line} className={`tbox-sel${focused ? "" : " idle"}`} style={{ left: s.x0 * scale, top: lineTop(s.line), width: (s.x1 - s.x0) * scale, height: layout.lineHeight * scale }} />
        ))}
        <StyledText box={draft} faces={faces} />
        {composed.map((s) => (
          <div key={s.line} className="tbox-composing" style={{ left: s.x0 * scale, top: lineTop(s.line) + (layout.ascent + draft.size * 0.14) * scale, width: (s.x1 - s.x0) * scale }} />
        ))}
        {focused && sel.start === sel.end && (
          // keyed by its place: the blink starts over whenever the caret moves
          <div key={`${caret.line}:${caret.x}`} className="tbox-caret" style={{ left: caret.x * scale, top: lineTop(caret.line), height: layout.lineHeight * scale }} />
        )}
      </div>
      <textarea
        ref={(t) => {
          own.current = t;
          if (typeof ref === "function") ref(t);
          else if (ref) ref.current = t;
        }}
        className="tbox-editor"
        {...{ [KEEP_DRAFT_ATTR]: "" }}
        wrap="off"
        spellCheck={false}
        autoComplete="off"
        value={draft.text}
        style={{
          left: draft.x * scale,
          top: draft.y * scale,
          width: (layout.width + slack) * scale,
          height: layout.height * scale,
          ...textCss(layout, draft, scale),
          color: "transparent",
        }}
        onChange={(e) => {
          onText(e.currentTarget.value, e.currentTarget.selectionEnd);
          readSel();
        }}
        onKeyDown={(e) => {
          // never act on keys that belong to an IME composition (it would duplicate the last syllable)
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            onCommit();
          } else setTimeout(readSel, 0); // once the key has moved the caret (selectionchange can lag)
        }}
        onKeyUp={readSel}
        onCompositionStart={(e) => setComposing(e.currentTarget.selectionStart)}
        onCompositionEnd={() => setComposing(null)}
        onFocus={() => {
          setFocused(true);
          readSel();
        }}
        onBlur={() => setFocused(false)}
        onScroll={(e) => {
          e.currentTarget.scrollTop = 0;
          e.currentTarget.scrollLeft = 0;
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={onMouseDown}
      />
      {missing.length > 0 && (
        <div className="glyph-warning" style={{ left: draft.x * scale, top: (draft.y + layout.height) * scale + 4 }}>
          Not in Pretendard: {missing.join(" ")} (saved as empty boxes in the PDF)
        </div>
      )}
    </>
  );
}

