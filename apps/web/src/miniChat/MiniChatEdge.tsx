import {
  DESKTOP_MINI_CHAT_HANDLE_WINDOW_NAME,
  type DesktopScreenEdge,
  type Mate,
} from "@synara/contracts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { MateFace, mateMood } from "../components/mates/MateFace";
import { useMateAnswering } from "../components/mates/thread/useMateThread";
import { useTranslation } from "../i18n";
import "../components/mates/kit/holobot.css";
import "./miniChatEdge.css";
import { acquireMiniChatWindow, type MiniChatWindowHost } from "./miniChatWindow";

export default function MiniChatEdge({
  mate,
  edge,
  onOpen,
}: {
  mate: Mate;
  edge: DesktopScreenEdge;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [host, setHost] = useState<MiniChatWindowHost | null>(null);
  const [peek, setPeek] = useState(false);
  const answering = useMateAnswering(mate.threadId);

  useEffect(() => {
    const acquired = acquireMiniChatWindow(mate.name, DESKTOP_MINI_CHAT_HANDLE_WINDOW_NAME);
    if (!acquired) {
      onOpen();
      return;
    }
    setHost(acquired.host);
    return () => {
      setHost(null);
      acquired.release();
    };
  }, [mate.name, onOpen]);

  const show = (next: boolean) => {
    setPeek(next);
    void window.desktopBridge?.miniChat?.setTucked?.(next ? "peek" : "tucked");
  };

  if (!host) return null;
  return createPortal(
    <button
      type="button"
      className="hb mini-chat-edge"
      data-edge={edge}
      data-peek={peek || undefined}
      aria-label={t("chat:miniChatShow", { name: mate.name })}
      onMouseEnter={() => show(true)}
      onMouseLeave={() => show(false)}
      onClick={onOpen}
    >
      <svg className="mini-chat-edge__cradle" viewBox="0 0 52 104" aria-hidden="true">
        <path d="M0 6C0 20 39 22 39 52S0 84 0 98Z" />
      </svg>
      <span className="mini-chat-edge__face">
        <MateFace mate={mate} size={44} mood={answering ? "working" : mateMood(mate.status)} />
      </span>
      <span className="mini-chat-edge__ask" aria-hidden="true">
        {t("chat:miniChatAsk", { name: mate.name })}
      </span>
    </button>,
    host.root,
  );
}
