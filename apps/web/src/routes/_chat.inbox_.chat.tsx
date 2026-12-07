import { createFileRoute, redirect } from "@tanstack/react-router";

import { CHAT_RECAPS_ON } from "~/betaFeatures";
import InboxChat from "~/components/inbox/InboxChat";

// The Inbox chat (Beta): every finished chat's recap as a message. Where chat recaps are off,
// the Inbox page.
export const Route = createFileRoute("/_chat/inbox_/chat")({
  beforeLoad: () => {
    if (!CHAT_RECAPS_ON) throw redirect({ to: "/inbox", replace: true });
  },
  component: InboxChat,
});
