// FILE: MascotPicker.tsx
// Purpose: A mate's look: one row of shapes in the chosen color, one row of colors. Shared by the
//          mate sheet (edit) and the New mate steps. Each row is a radio group: Tab reaches the
//          chosen one, the arrow keys move the choice (Synara's useRadioGroupKeyboardNav).
// Layer: SynMate editor UI
// Exports: MascotPicker

import {
  MATE_MASCOT_COLORS,
  MATE_MASCOT_SHAPES,
  type MateMascot,
  type MateMascotShape,
} from "@synara/contracts";

import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { useTranslation } from "~/i18n";

import { MateMascot as MascotGlyph } from "../kit/Mascot";
import { mascotTone } from "../kit/mascotTones";

/** Every shape a mate may take: all but SynMate's own. */
const PICKER_SHAPES = MATE_MASCOT_SHAPES.filter((shape) => shape !== "synara");
const COLOR_KEYS = ["blue", "orange", "green", "purple", "red", "teal", "yellow", "gray"] as const;

/** The roving tab stop: the chosen item, or the first one when the choice is not in the row. */
function tabStop<T extends string>(values: readonly T[], value: T, item: T, tabIndex: number) {
  if (values.includes(value)) return tabIndex;
  return item === values[0] ? 0 : -1;
}

export function MascotPicker({
  mascot,
  onChange,
  large = false,
}: {
  readonly mascot: MateMascot;
  readonly onChange: (mascot: MateMascot) => void;
  /** The New mate step, where the look is the choice: bigger faces and colors, more room. */
  readonly large?: boolean;
}) {
  const { t } = useTranslation();
  const shapeItem = useRadioGroupKeyboardNav<MateMascotShape>({
    values: PICKER_SHAPES,
    value: mascot.shape,
    onValueChange: (shape) => onChange({ ...mascot, shape }),
  });
  const colorItem = useRadioGroupKeyboardNav<string>({
    values: MATE_MASCOT_COLORS,
    value: mascot.color,
    onValueChange: (color) => onChange({ ...mascot, color }),
  });
  return (
    <div
      className={large ? "mate-sheet__pickers mate-sheet__pickers--large" : "mate-sheet__pickers"}
    >
      <div className="mate-sheet__row" role="radiogroup" aria-label={t("matesEditor:shape")}>
        {PICKER_SHAPES.map((shape) => {
          const item = shapeItem(shape);
          return (
            <button
              key={shape}
              type="button"
              role="radio"
              aria-checked={mascot.shape === shape}
              aria-label={t(`matesEditor:shape_${shape}`)}
              title={t(`matesEditor:shape_${shape}`)}
              className="mate-sheet__swatch"
              ref={item.ref}
              tabIndex={tabStop(PICKER_SHAPES, mascot.shape, shape, item.tabIndex)}
              onKeyDown={item.onKeyDown}
              onClick={() => onChange({ ...mascot, shape })}
            >
              <MascotGlyph shape={shape} color={mascot.color} size={large ? 30 : 22} still />
            </button>
          );
        })}
      </div>
      <div className="mate-sheet__row" role="radiogroup" aria-label={t("matesEditor:color")}>
        {MATE_MASCOT_COLORS.map((color, index) => {
          const item = colorItem(color);
          return (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={mascot.color === color}
              aria-label={t(`matesEditor:color_${COLOR_KEYS[index] ?? "gray"}`)}
              title={t(`matesEditor:color_${COLOR_KEYS[index] ?? "gray"}`)}
              className="mate-sheet__color"
              style={{ background: mascotTone(color) }}
              ref={item.ref}
              tabIndex={tabStop(MATE_MASCOT_COLORS, mascot.color, color, item.tabIndex)}
              onKeyDown={item.onKeyDown}
              onClick={() => onChange({ ...mascot, color })}
            />
          );
        })}
      </div>
    </div>
  );
}
