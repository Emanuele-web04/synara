// FILE: TranscriptDividerRule.tsx
// Purpose: The hairline on either side of a transcript boundary label (fork source,
// provider handoff, usage-limit pause), so every boundary shares one rule. `className`
// tints it for a boundary that calls for attention (a mate thread's "New" divider).
// Layer: Chat transcript UI

import { cn } from "~/lib/utils";

export function TranscriptDividerRule({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("h-px min-w-0 flex-1 bg-[color:var(--color-border-light)]", className)}
    />
  );
}
