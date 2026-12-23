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
