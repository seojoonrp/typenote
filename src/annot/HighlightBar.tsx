// Color swatches, opacity slider and delete for a highlight (or the highlight tool defaults).
import type { CSSProperties } from "react";
import { Icon } from "../ui/Icon";
import { useKeepInside } from "./floating";
import type { HighlightStyle } from "./highlightStyle";
import { Swatches } from "./Swatches";

type Props = {
  value: HighlightStyle;
  onChange(patch: Partial<HighlightStyle>, merge?: string): void;
  onDelete?: () => void;
  className?: string;
  style?: CSSProperties;
};

export function HighlightBar({ value, onChange, onDelete, className, style }: Props) {
  const pct = Math.round(value.opacity * 100);
  const ref = useKeepInside(style?.left);
  return (
    <div ref={ref} className={`attr-bar ${className ?? ""}`} style={style} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Swatches kind="highlight" value={value.color} onChange={(color, merge) => onChange({ color }, merge)} />
      <span className="sep" />
      <input
        type="range"
        className="opacity"
        min={10}
        max={100}
        step={10}
        value={pct}
        title="Opacity"
        aria-label="Opacity"
        onChange={(e) => onChange({ opacity: Number(e.currentTarget.value) / 100 }, "opacity")}
      />
      <span className="opacity-label">{pct}%</span>
      {onDelete && (
        <>
          <span className="sep" />
          <button className="danger" onClick={onDelete} title="Delete (Del)" aria-label="Delete">
            <Icon name="trash" size={16} />
          </button>
        </>
      )}
    </div>
  );
}
