import { type ComponentProps } from "react";

import { cn } from "~/lib/utils";
import {
  CHAT_CONTENT_CARD_CLASS_NAME,
  CHAT_CONTENT_CARD_FRAME_CLASS_NAME,
  CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
} from "./chat/composerPickerStyles";

export function ContentCardBody({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className="chat-content-card-clip">
      <div className={cn(CHAT_CONTENT_CARD_CLASS_NAME, className)} {...props} />
    </div>
  );
}

export function ContentCard({
  frameClassName,
  ...props
}: ComponentProps<"div"> & { frameClassName?: string }) {
  return (
    <div
      className={cn(
        CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
        CHAT_CONTENT_CARD_FRAME_CLASS_NAME,
        frameClassName,
      )}
    >
      <ContentCardBody {...props} />
    </div>
  );
}
