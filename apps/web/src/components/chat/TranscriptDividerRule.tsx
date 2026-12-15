import { cn } from "~/lib/utils";

export function TranscriptDividerRule({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("h-px min-w-0 flex-1 bg-[color:var(--color-border-light)]", className)}
    />
  );
}
