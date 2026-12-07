// The five swatches of an attribute bar and the color wheel that changes the chosen one.
// A swatch applies its color. The wheel does not pick a one-off color: it recolors the swatch
// that is in use (and with it whatever that swatch was just applied to).
import { useRef, type MouseEvent } from "react";
import type { RGB } from "../pdf/engine/model";
import { setPaletteColor, usePalette, type PaletteKind } from "./palette";
import { cssColor, hexToRgb, rgbToHex, sameColor } from "./style";

type Props = {
  kind: PaletteKind;
  /** the color in use (of the box, the highlight or the tool defaults) */
  value: RGB;
  onChange(color: RGB, merge?: string): void;
  /** mousedown on a swatch (the text bar keeps the focus in the text being typed) */
  onSwatchMouseDown?: (e: MouseEvent) => void;
  /** the wheel was closed */
  onDone?: () => void;
};

export function Swatches({ kind, value, onChange, onSwatchMouseDown, onDone }: Props) {
  const colors = usePalette(kind);
  const active = colors.findIndex((c) => sameColor(c, value));
  /** the swatch the open wheel is changing (the first of two equal ones would otherwise take over) */
  const editing = useRef(-1);
  return (
    <>
      {colors.map((c, i) => (
        <button
          key={i}
          onMouseDown={onSwatchMouseDown}
          className={`swatch${i === active ? " active" : ""}`}
          style={{ background: cssColor(c) }}
          title={`Color ${i + 1}`}
          aria-label={`Color ${i + 1}`}
          aria-pressed={i === active}
          onClick={() => onChange(c)}
        />
      ))}
      <input
        type="color"
        className="picker"
        disabled={active < 0}
        title={active < 0 ? "Pick a swatch first, then change its color here" : `Change color ${active + 1}`}
        aria-label="Change the selected swatch's color"
        value={rgbToHex(active >= 0 ? colors[active]! : value)}
        onPointerDown={() => (editing.current = active)}
        onChange={(e) => {
          const index = editing.current >= 0 ? editing.current : active;
          if (index < 0) return;
          const color = hexToRgb(e.currentTarget.value);
          editing.current = index;
          setPaletteColor(kind, index, color);
          onChange(color, "color");
        }}
        onBlur={() => {
          editing.current = -1;
          onDone?.();
        }}
      />
    </>
  );
}
