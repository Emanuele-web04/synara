// FILE: useDisclosurePresence.ts
// Purpose: Keeps a disclosure's content mounted through the shared close transition, so it
//          slides or folds away instead of vanishing first; opening mounts it at once.
// Layer: Web hook
// Exports: useDisclosurePresence

import { useEffect, useState } from "react";

import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../lib/disclosureMotion";

/** True while `open`, and on through the shared close transition after it turns false. */
export function useDisclosurePresence(open: boolean): boolean {
  const [present, setPresent] = useState(open);

  // Opening mounts the content at once; only the delayed unmount needs a timer.
  if (open && !present) setPresent(true);

  useEffect(() => {
    if (open || !present) return;
    const cleanup = window.setTimeout(
      () => setPresent(false),
      DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS,
    );
    return () => window.clearTimeout(cleanup);
  }, [open, present]);

  return open || present;
}
