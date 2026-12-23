import { PROVIDER_DISPLAY_NAMES, type Swarm } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { formatRateLimitResetCountdown } from "~/lib/rateLimits";

export function SwarmNotes({ swarm, className }: { swarm: Swarm; className?: string }) {
  const { t } = useTranslation();
  const statusNote =
    swarm.status === "paused"
      ? t("chat:swarm_paused")
      : swarm.status === "stopped"
        ? t("chat:swarm_stopped")
        : swarm.status === "dismissed"
          ? t("chat:swarm_dismissed")
          : null;
  const holdNotes = swarm.usageHolds.map((hold) => {
    const provider = PROVIDER_DISPLAY_NAMES[hold.provider];
    if (hold.usedPercent === null) return t("chat:swarm_holdUnreadable", { provider });
    const resets = hold.resetsAt ? formatRateLimitResetCountdown(hold.resetsAt) : "";
    const held = t("chat:swarm_hold", { provider, percent: Math.round(hold.usedPercent) });
    return resets ? `${held} · ${resets}` : held;
  });
  const notes = [...(statusNote ? [statusNote] : []), ...holdNotes];
  if (notes.length === 0) return null;
  return (
    <div role="status" className={className}>
      {notes.map((note) => (
        <p key={note} className="text-ui-sm text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}
