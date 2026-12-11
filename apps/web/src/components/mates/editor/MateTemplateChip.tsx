// FILE: MateTemplateChip.tsx
// Purpose: One role a new mate can start from, as a chip: the role's mascot and its name, filled
//          while it is the chosen one (always, in the New mate steps' row of capsules). Shared by
//          the mate sheet and the New mate steps.
// Layer: SynMate editor UI
// Exports: MateTemplateChip

import type { MateTemplate } from "@synara/shared/mates";

import { CapsuleButton } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";

export function MateTemplateChip({
  template,
  chosen,
  size,
  filled = false,
  onPick,
}: {
  readonly template: MateTemplate;
  readonly chosen: boolean;
  /** "small": the sheet's 24 px pill; "compact": the New mate steps' 28 px pill. */
  readonly size: "small" | "compact";
  /** A filled capsule even when not chosen (the chosen one adds its outline). */
  readonly filled?: boolean;
  readonly onPick: () => void;
}) {
  return (
    <CapsuleButton
      kind={chosen || filled ? "normal" : "ghost"}
      small={size === "small"}
      compact={size === "compact"}
      chosen={chosen}
      onClick={onPick}
    >
      <MateMascot shape={template.mascot.shape} color={template.mascot.color} size={14} still />
      {template.name}
    </CapsuleButton>
  );
}
