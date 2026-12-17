import { useEffect, useState } from "react";

import { StatusDot } from "~/components/ui/status-chip";
import { subscribeComposerTransportStatus } from "~/lib/composerTransportStatus";
import { ComposerCapsule } from "./ComposerCapsule";

export function ComposerTransportNotice() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => subscribeComposerTransportStatus(setMessage), []);

  if (message === null) return null;

  return (
    <ComposerCapsule role="status" icon={<StatusDot aria-hidden className="bg-amber-500" />}>
      <span className="text-muted-foreground">{message}</span>
    </ComposerCapsule>
  );
}
