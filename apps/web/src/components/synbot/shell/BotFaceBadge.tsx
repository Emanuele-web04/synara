// FILE: BotFaceBadge.tsx
// Purpose: A bot's face in the SynBot sidebar with its status badge at the face's bottom-right
//          corner (botBadge.logic.ts): Synara's running-thread spinner while it works, an amber
//          dot while it waits for the user, Synara's unread dot while it has something new, and
//          SynBot's star on its tile otherwise. Rows and tiles share it; the spinner stands
//          still under reduced motion.
// Layer: SynBot UI
// Exports: BotFaceBadge

import type { ReactNode } from "react";

import { useTranslation } from "~/i18n";
import type { BotBadgeState } from "~/synbot/botBadge.logic";

import { SidebarUnreadCompletionGlyph } from "../../SidebarStatusTrailingGlyph";
import { ThreadRunningSpinner } from "../../ThreadRunningSpinner";
import { StatusDot } from "../../ui/status-chip";
import { Icon } from "../kit/Icon";

function BadgeGlyph({ state }: { readonly state: BotBadgeState }) {
  const { t } = useTranslation();
  switch (state) {
    case "working":
      return <ThreadRunningSpinner className="size-2.5 text-[var(--hb-tone-active-text)]" />;
    case "waiting":
      return <StatusDot aria-hidden className="size-2 bg-[var(--warning)]" />;
    case "unread":
      return <SidebarUnreadCompletionGlyph className="size-2" label={t("synbot:unread")} />;
    case "star":
      return <Icon name="star" size="xs" />;
  }
}

/** The face with its badge (none when `state` is null). */
export function BotFaceBadge({
  face,
  state,
}: {
  readonly face: ReactNode;
  readonly state: BotBadgeState | null;
}) {
  return (
    <span className="bot-face-badge">
      {face}
      {state ? (
        <span className="bot-face-badge__badge" data-state={state}>
          <BadgeGlyph state={state} />
        </span>
      ) : null}
    </span>
  );
}
