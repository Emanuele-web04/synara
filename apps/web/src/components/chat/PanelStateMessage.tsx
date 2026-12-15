// Centered muted "empty / unavailable / hint" text shared by dock panes
// (GitPanel, DiffPanel, right-dock placeholders) so the repeated
// flex-center + muted-foreground block lives in one place.
// Note: For skeleton/loading states with aria-live semantics use DiffPanelLoadingState;
// this is the plain text-only state block.

import { type ReactNode } from "react";

import { cn } from "~/lib/utils";

export function PanelStateMessage(props: {
  children: ReactNode;
  density?: "comfortable" | "compact";
  fill?: "full" | "flex";
  className?: string;
}) {
  const density = props.density ?? "comfortable";
  const fill = props.fill ?? "full";
  return (
    <div
      className={cn(
        "flex w-full items-center justify-center text-center",
        fill === "full" ? "h-full min-h-0" : "flex-1",
        density === "comfortable"
          ? "p-6 text-ui leading-snug text-muted-foreground"
          : "px-5 text-ui leading-snug text-muted-foreground",
        props.className,
      )}
    >
      {props.children}
    </div>
  );
}
