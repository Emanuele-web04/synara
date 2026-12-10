import { createFileRoute, redirect } from "@tanstack/react-router";

import { inboxChatOpens } from "~/chatRecaps/chatRecapsStore";
import InboxChat from "~/components/inbox/InboxChat";

// The Inbox chat (Beta label): every finished chat's recap as a message. Where chat recaps are
// off, or the host asks for Synara Alto, the Inbox page.
export const Route = createFileRoute("/_chat/inbox_/chat")({
  beforeLoad: () => {
    if (!inboxChatOpens()) throw redirect({ to: "/inbox", replace: true });
  },
  component: InboxChat,
});
