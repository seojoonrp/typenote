// The selected page text (select tool). Ctrl+C copies it; nothing else is shown.
import type { Quad } from "../pdf/engine/model";
import { quadsBounds } from "./highlightStyle";
import type { TextSelection } from "./useTextSelection";

export function SelectionLayer({ ts, scale }: { ts: TextSelection; scale: number }) {
  const sel = ts.selection;
  if (!sel) return null;
  return (
    <div className="text-selection">
      {sel.quads.map((q, i) => (
        <QuadShape key={i} q={q} scale={scale} />
      ))}
    </div>
  );
}

function QuadShape({ q, scale }: { q: Quad; scale: number }) {
  const [x0, y0, x1, y1] = quadsBounds([q]);
  const pts = [
    [q[0], q[1]],
    [q[2], q[3]],
    [q[6], q[7]],
    [q[4], q[5]],
  ]
    .map(([x, y]) => `${(x! - x0) * scale},${(y! - y0) * scale}`)
    .join(" ");
  return (
    <svg className="selection-shape" style={{ left: x0 * scale, top: y0 * scale }} width={(x1 - x0) * scale} height={(y1 - y0) * scale}>
      <polygon points={pts} />
    </svg>
  );
}
