import { createFileRoute, redirect } from "@tanstack/react-router";

import { inboxChatOpens } from "~/chatRecaps/chatRecapsStore";
import InboxChat from "~/components/inbox/InboxChat";

export const Route = createFileRoute("/_chat/inbox_/chat")({
  beforeLoad: () => {
    if (!inboxChatOpens()) throw redirect({ to: "/inbox", replace: true });
  },
  component: InboxChat,
});
