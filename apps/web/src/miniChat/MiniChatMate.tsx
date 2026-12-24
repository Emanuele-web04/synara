import type { Mate } from "@synara/contracts";
import type { ReactNode } from "react";

import { ThreadPane } from "../components/mates/thread/ThreadPane";
import "../components/mates/kit/holobot.css";
import "../components/mates/shell/shell.css";

export default function MiniChatMate({
  mate,
  composerLeading,
}: {
  mate: Mate;
  composerLeading: ReactNode;
}) {
  return (
    <div className="hb mates-shell">
      <ThreadPane
        key={mate.id}
        mate={mate}
        openWorkerThreadId={null}
        composerLeading={composerLeading}
      />
    </div>
  );
}
