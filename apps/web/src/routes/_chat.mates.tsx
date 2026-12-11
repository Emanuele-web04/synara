// FILE: _chat.mates.tsx
// Purpose: The Mates page (Beta): HoloBot's sidebar in the rail panel, the selected mate's
//          thread in the main column. `?mate=<id>` picks the mate (SynMate without it); `?task=` opens
//          a task's own thread in the right pane.
// Layer: Route

import { createFileRoute, redirect } from "@tanstack/react-router";

import { MATES_ON } from "~/betaFeatures";
import MatesPage from "~/components/mates/shell/MatesPage";

export interface MatesSearch {
  readonly mate?: string;
  readonly task?: string;
  readonly new?: "mate";
}

const text = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);

export const Route = createFileRoute("/_chat/mates")({
  validateSearch: (search: Record<string, unknown>): MatesSearch => {
    const mate = text(search.mate);
    const task = text(search.task);
    return {
      ...(mate ? { mate } : {}),
      ...(task ? { task } : {}),
      ...(search.new === "mate" ? { new: "mate" as const } : {}),
    };
  },
  beforeLoad: () => {
    if (!MATES_ON) throw redirect({ to: "/", replace: true });
  },
  component: MatesPage,
});
