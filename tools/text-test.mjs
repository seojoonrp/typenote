// Writes a CDP step file (for run-app.ps1) that drives the text box UI with real input events:
// typing, Korean IME composition, select/drag/nudge, styles, bold parts, undo/redo, rotated page.
// Needs the dev hook window.__typenote (dev builds only) and a PDF with a /Rotate 90 page 2
// (spike/out/test.pdf).
//   node tools/text-test.mjs <work dir>
//   powershell -File tools/run-app.ps1 -Steps <work dir>/text-steps.json -Pdf <work dir>/text-test.pdf
import fs from "node:fs";

const dir = (process.argv[2] ?? "").replaceAll("\\", "/");
if (!dir) throw new Error("usage: node tools/text-test.mjs <work dir>");

const helpers = `
window.__pt = (x, y) => {
  const el = document.querySelector('.page');
  const r = el.getBoundingClientRect();
  const w = __typenote.store.getState().doc.info.pages[+el.dataset.page - 1].width;
  const s = r.width / w;
  return [r.left + x * s, r.top + y * s];
};
window.__box = (i, fx = 0.5, fy = 0.5, dx = 0, dy = 0) => {
  const b = [...document.querySelectorAll('.tbox')][i].getBoundingClientRect();
  return [b.left + b.width * fx + dx, b.top + b.height * fy + dy];
};
window.__el = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; };
window.__s = () => {
  const s = __typenote.store.getState();
  return {
    boxes: s.textBoxes.map((b) => ({ p: b.page, x: +b.x.toFixed(1), y: +b.y.toFixed(1), t: b.text, size: b.size, w: b.weight[0], b: b.bold, c: b.color.map((v) => +v.toFixed(2)) })),
    undo: s.canUndo, redo: s.canRedo, dirty: s.dirty,
    active: document.activeElement?.tagName, editing: !!document.querySelector('.tbox-editor'),
    bar: !!document.querySelector('.attr-bar.floating'), warn: document.querySelector('.glyph-warning')?.textContent ?? null,
    page: document.querySelector('.pages')?.textContent,
  };
};
// the editor: the textarea's selection, the drawn runs (B: bold, r: regular), caret and selection
window.__ed = () => {
  const t = document.querySelector('.tbox-editor');
  const rich = document.querySelector('.tbox-rich');
  const caret = document.querySelector('.tbox-caret');
  const r = rich?.getBoundingClientRect();
  return {
    sel: t && [t.selectionStart, t.selectionEnd],
    runs: rich && [...rich.childNodes].filter((n) => n.nodeType === 3 || n.tagName === 'SPAN').map((n) => (n.nodeType === 1 && n.style.fontWeight === '600' ? 'B:' : 'r:') + n.textContent),
    caretX: caret && +(caret.getBoundingClientRect().left - r.left).toFixed(1),
    selected: document.querySelectorAll('.tbox-sel').length,
    composing: document.querySelectorAll('.tbox-composing').length,
    bOn: document.querySelector('.attr-bar.floating .weight')?.classList.contains('active') ?? null,
  };
};
// a point in the editor: fraction fx of the width of the first n characters of its first run
window.__edAt = (chars) => {
  const rich = document.querySelector('.tbox-rich');
  const range = document.createRange();
  const walker = document.createTreeWalker(rich, NodeFilter.SHOW_TEXT);
  let left = chars, node;
  while ((node = walker.nextNode())) {
    if (left <= node.length) break;
    left -= node.length;
  }
  range.setStart(node, left); range.setEnd(node, left);
  const r = range.getBoundingClientRect();
  return [r.left, r.top + r.height / 2];
};
'ok'`;

const st = (label) => ({ label, eval: "__s()" });
const ed = (label) => ({ label, eval: "__ed()" });
const type = (text) => ({ cmd: "Input.insertText", params: { text }, label: `type ${JSON.stringify(text)}` });
const compose = (text) => ({ cmd: "Input.imeSetComposition", params: { text, selectionStart: text.length, selectionEnd: text.length }, label: `compose ${text}` });

const steps = [
  { wait: 2500 },
  { label: "helpers", eval: helpers },
  { key: "0", mods: 2, label: "fit page" },
  { key: "t", label: "text tool" },
  { wait: 300 },

  // A. type two lines, Esc commits
  { click: "__pt(80, 150)", label: "click to start a box" },
  { wait: 200 },
  st("A1 editing (expect editing, TEXTAREA)"),
  type("안녕하세요 Typenote"),
  { key: "Enter" },
  type("둘째 줄"),
  { key: "Escape" },
  { wait: 300 },
  st("A2 committed (1 box, 2 lines, nothing selected)"),

  // B. IME: Esc and Enter during composition must not commit or add lines; no duplicated syllable
  { click: "__pt(80, 260)", label: "new box" },
  compose("한"),
  { key: "Escape", composing: true, label: "Esc while composing (ignored)" },
  st("B1 still editing"),
  type("한"),
  compose("글"),
  { key: "Enter", composing: true, label: "Enter while composing (ignored)" },
  type("글"),
  { key: "Escape" },
  { wait: 300 },
  st("B2 expect '한글' once"),
  // clicking away while a syllable is still composing keeps it exactly once
  { click: "__pt(80, 340)", label: "new box" },
  compose("자"),
  { click: "__pt(300, 640)", label: "click away mid-composition" },
  { key: "Escape", label: "end the empty box" },
  { wait: 300 },
  st("B3 expect '자' once, no empty box"),

  // C. select tool: select, drag, nudge (merged undo step)
  { key: "v", label: "select tool" },
  { click: "__box(0)", label: "select box 0" },
  st("C1 selected (bar)"),
  { drag: { from: "__box(0)", to: "__box(0, 0.5, 0.5, 60, 40)" }, label: "drag box 0" },
  { wait: 200 },
  st("C2 moved"),
  { key: "ArrowRight" }, { key: "ArrowRight" }, { key: "ArrowRight" },
  { key: "ArrowDown", mods: 8 },
  { wait: 200 },
  st("C3 nudged +3, +10"),
  { key: "z", mods: 2, label: "Ctrl+Z (all nudges)" },
  { wait: 200 },
  st("C4 back to dragged position"),
  { key: "z", mods: 2, label: "Ctrl+Z (drag)" },
  { wait: 200 },
  st("C5 back to original position"),

  // D. styles on the selected box
  { click: "__box(0)", label: "select box 0" },
  { key: "b", mods: 2, label: "Ctrl+B" },
  { key: ".", mods: 2 | 8, label: "Ctrl+Shift+." },
  { click: "__el('.attr-bar.floating .swatch[title=\"Color 2\"]')", label: "blue swatch" },
  { wait: 200 },
  st("D1 semibold, 14pt, blue"),

  // E. double-click re-edits the same box, the caret where it was clicked (__box: the middle of
  // the box, i.e. inside line 1); Ctrl+End then types at the end
  { click: "__box(0)", count: 2, label: "double-click box 0" },
  { wait: 200 },
  { label: "caret at the click, not at the end", eval: "(() => { const t = document.querySelector('.tbox-editor'); return [t.selectionStart, t.value.length]; })()" },
  { key: "End", mods: 2, label: "Ctrl+End" },
  type(" 추가"),
  { key: "Escape" },
  { wait: 200 },
  st("E1 text ends with ' 추가'"),

  // F. delete, undo, redo (finishing the edit left nothing selected)
  { click: "__box(0)", label: "select box 0" },
  { key: "Delete" },
  st("F1 deleted"),
  { key: "z", mods: 2, label: "Ctrl+Z" },
  st("F2 restored"),
  { key: "y", mods: 2, label: "Ctrl+Y" },
  st("F3 deleted again"),
  { key: "z", mods: 2, label: "Ctrl+Z" },
  st("F4 restored"),

  // G. an empty box is not created
  { key: "t", label: "text tool" },
  { click: "__pt(400, 700)", label: "click, type nothing" },
  { key: "Escape" },
  st("G1 no new box"),

  // H. glyph missing from Pretendard
  { click: "__pt(80, 450)" },
  type("이모지 😀"),
  st("H1 warning shown"),
  { key: "Escape" },

  // I. rotated page
  { key: "Escape", label: "deselect" },
  { key: "PageDown", label: "to page 2 (/Rotate 90)" },
  { wait: 400 },
  { click: "__pt(80, 200)" },
  type("회전 페이지 상자"),
  { key: "Escape" },
  { wait: 300 },
  st("I1 box on page index 1"),
  { shot: `${dir}/text-p2.png` },
  { key: "PageUp", label: "back to page 1" },
  { wait: 600 },
  { key: "Escape", label: "deselect" },
  { wait: 300 },
  { shot: `${dir}/text-p1.png` },

  // K. bold parts: Ctrl+B on a selection, on a caret (what is typed next), on a mixed selection
  { key: "t", label: "text tool" },
  { click: "__pt(300, 560)", label: "new box" },
  type("가나다 ABC"),
  { key: "Home" },
  { key: "ArrowRight", mods: 8 }, { key: "ArrowRight", mods: 8 },
  { key: "b", mods: 2, label: "Ctrl+B on '가나'" },
  ed("K1 runs B:가나 r:다 ABC, 1 selection rect, B on"),
  { key: "End" },
  ed("K2 caret at the end, B off (after a regular letter)"),
  { key: "b", mods: 2, label: "Ctrl+B with a caret" },
  compose("굵"),
  ed("K3 composing 굵 in bold (underline 1), B on"),
  type("굵"),
  type("X"),
  { key: "b", mods: 2, label: "Ctrl+B with a caret: back to regular" },
  type("y"),
  ed("K4 runs … r:다 ABC B:굵X r:y"),
  // drag over 'ABC 굵' with the mouse (regular + bold): Ctrl+B makes all of it bold, again none
  { drag: { from: "__edAt(4)", to: "__edAt(9)" }, label: "drag-select 'ABC 굵'" },
  ed("K5 sel [4, 9]"),
  { key: "b", mods: 2, label: "Ctrl+B on a mixed selection" },
  ed("K6 'ABC 굵' all bold"),
  { key: "b", mods: 2, label: "Ctrl+B on an all-bold selection" },
  ed("K7 'ABC 굵' regular (X stays bold)"),
  { click: "__edAt(1)", count: 2, label: "double-click the first word" },
  ed("K8 sel [0, 3]"),
  { click: "__edAt(6)", label: "click after 'AB': caret by the drawn glyphs" },
  ed("K9 sel [6, 6]"),
  { key: "Escape" },
  { wait: 300 },
  st("K10 committed: weight r, bold [[0,2],[9,10]]"),
  // the whole box (select tool): mixed -> all bold -> regular
  { key: "v", label: "select tool" },
  { click: "__box(document.querySelectorAll('.tbox').length - 1)", label: "select the mixed box" },
  { key: "b", mods: 2, label: "Ctrl+B on the box" },
  { wait: 200 },
  st("K11 last box semibold, no ranges"),
  { key: "b", mods: 2, label: "Ctrl+B again" },
  { wait: 200 },
  st("K12 last box regular"),
  { key: "z", mods: 2 }, { key: "z", mods: 2 },
  { wait: 200 },
  st("K13 two undos: mixed again"),
  { key: "Escape", label: "deselect" },
  { cmd: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 5, y: 5 }, label: "mouse away" },
  { wait: 300 },
  { shot: `${dir}/text-bold.png` },
  { wait: 3500 },
  st("J autosaved (dirty false)"),
];
fs.writeFileSync(`${dir}/text-steps.json`, JSON.stringify(steps, null, 2) + "\n");
console.log(`wrote ${dir}/text-steps.json; copy spike/out/test.pdf to ${dir}/text-test.pdf`);
