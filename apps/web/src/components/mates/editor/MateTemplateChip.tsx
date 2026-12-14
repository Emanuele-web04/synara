// FILE: MateTemplateChip.tsx
// Purpose: One role a new mate can start from, as a chip: the role's mascot and its name, filled
//          while it is the chosen one. The mate sheet's row of roles (New mate offers them as
//          its "Use a preset" menu).
// Layer: SynMate editor UI
// Exports: MateTemplateChip

import type { MateTemplate } from "@synara/shared/mates";

import { CapsuleButton } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";

export function MateTemplateChip({
  template,
  chosen,
  onPick,
}: {
  readonly template: MateTemplate;
  readonly chosen: boolean;
  readonly onPick: () => void;
}) {
  return (
    <CapsuleButton kind={chosen ? "normal" : "ghost"} small chosen={chosen} onClick={onPick}>
      <MateMascot shape={template.mascot.shape} color={template.mascot.color} size={14} still />
      {template.name}
    </CapsuleButton>
  );
}
