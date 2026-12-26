import type { Mate } from "@synara/contracts";

import type { QuickComposerSlots } from "../components/ChatView";
import { ThreadPane } from "../components/mates/thread/ThreadPane";
import "../components/mates/kit/holobot.css";
import "../components/mates/shell/shell.css";

export default function MiniChatMate({
  mate,
  quickComposer,
}: {
  mate: Mate;
  quickComposer: QuickComposerSlots | undefined;
}) {
  return (
    <div className="hb mates-shell">
      <ThreadPane
        key={mate.id}
        mate={mate}
        openWorkerThreadId={null}
        quickComposer={quickComposer}
      />
    </div>
  );
}
