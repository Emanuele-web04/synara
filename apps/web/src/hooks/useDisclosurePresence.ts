import { useEffect, useState } from "react";

import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../lib/disclosureMotion";

export function useDisclosurePresence(open: boolean): boolean {
  const [present, setPresent] = useState(open);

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
