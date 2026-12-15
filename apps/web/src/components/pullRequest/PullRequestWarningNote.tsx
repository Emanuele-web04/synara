import type { HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import { PR_META_TEXT_CLASS_NAME } from "./pullRequestText";

export type PullRequestWarningNoteShape = "note" | "callout" | "banner";

const SHAPE_CLASS_NAME: Record<PullRequestWarningNoteShape, string> = {
  /** Inline inside a section that already has padding (the Comments list): tight and compact. */
  note: "rounded-md px-2 py-1.5",
  callout: "rounded-lg px-3 py-2",
  /** Full-bleed across the top of a panel: squared off and down to its bottom rule, so it reads
   *  as part of the chrome instead of a card floating inside it. */
  banner: "rounded-none border-x-0 border-t-0 px-3 py-2",
};

export function PullRequestWarningNote({
  children,
  className,
  shape: shapeProp,
  ...props
}: HTMLAttributes<HTMLParagraphElement> & { shape?: PullRequestWarningNoteShape }) {
  const shape = shapeProp ?? "note";
  return (
    <p
      {...props}
      className={cn(
        PR_META_TEXT_CLASS_NAME,
        // Amber carries the signal through the border and tint only; the copy stays on the
        // readable card ink, exactly like the shared Alert recipe. `--warning-foreground` is
        // the on-fill contrast ink (the runtime theme resolves it to the surface color), so
        // painting text with it over a 4% tint renders it invisible.
        "border border-warning/32 bg-warning/4 text-card-foreground",
        SHAPE_CLASS_NAME[shape],
        className,
      )}
    >
      {children}
    </p>
  );
}
