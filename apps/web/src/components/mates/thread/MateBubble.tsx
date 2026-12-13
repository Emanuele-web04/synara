// FILE: MateBubble.tsx
// Purpose: A mate's words in a bubble: the chat's own bubble (the user's, in the mate's grey), with
//          its padding and corners: a capsule on one line, squircle corners once it wraps. A mate's
//          reply is never clamped. Where the thread can open images, the reply's pictures (image
//          links, Markdown images, image attachments; replyImages.ts) leave the words and show as
//          small previews under the bubble (ReplyImageRow).
// Layer: SynMate thread UI
// Exports: MateBubble

import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useAppSettings } from "~/appSettings";
import { useStableValue } from "~/hooks/useStableValue";
import { getAppTypographyScale } from "~/lib/appTypography";
import type { ChatAttachment } from "~/types";

import { CHAT_BUBBLE_CHROME_CLASS_NAME } from "../../chat/chatTypography";
import { UserMessageCollapsibleText } from "../../chat/UserMessageCollapsibleText";
import type { ExpandedImagePreview } from "../../chat/ExpandedImagePreview";
import { ChatText } from "./ChatText";
import { ReplyImageRow } from "./ReplyImageRow";
import { splitReplyImages, type ReplyImage } from "./replyImages";

const NO_TOGGLE = () => {};
const NO_IMAGES: readonly ReplyImage[] = [];

/** The same pictures in the same order: a streamed token that adds none keeps the row as is. */
function sameImages(previous: readonly ReplyImage[], next: readonly ReplyImage[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((image, index) => {
      const other = next[index]!;
      return (
        image.key === other.key &&
        image.src === other.src &&
        image.label === other.label &&
        image.kind === other.kind &&
        image.attachmentId === other.attachmentId &&
        image.thumbnailSrc === other.thumbnailSrc
      );
    })
  );
}

export function MateBubble({
  text,
  threadId = null,
  streaming = false,
  attachments,
  onExpandImage,
}: {
  readonly text: string;
  readonly threadId?: ThreadId | null;
  readonly streaming?: boolean;
  /** The reply's own attachments (its images show with the written ones). */
  readonly attachments?: readonly ChatAttachment[] | undefined;
  /** Opens the chat's image viewer; without it the pictures stay in the words as written. */
  readonly onExpandImage?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const { settings } = useAppSettings();
  const split = useMemo(
    () => (onExpandImage && threadId ? splitReplyImages(text, attachments) : null),
    [attachments, onExpandImage, text, threadId],
  );
  const words = split?.text ?? text;
  const images = useStableValue(split?.images ?? NO_IMAGES, sameImages);
  // thread.css sets the bubble's text at the chat size on the bubbles' compact leading.
  const lineHeightPx = getAppTypographyScale(settings.chatFontSizePx).chatPx * 1.38;
  // A reply of pictures alone draws no empty bubble above them.
  const bubble =
    images.length === 0 || words.trim() ? (
      <UserMessageCollapsibleText
        bubble={{ className: `bubble bubble--mate ${CHAT_BUBBLE_CHROME_CLASS_NAME}` }}
        collapsible={false}
        text={words}
        expanded
        lineHeightPx={lineHeightPx}
        onToggle={NO_TOGGLE}
      >
        <ChatText text={words} threadId={threadId} streaming={streaming} />
      </UserMessageCollapsibleText>
    ) : null;
  if (images.length === 0 || !threadId || !onExpandImage) return bubble;
  return (
    <div className="mate-stack">
      {bubble}
      <ReplyImageRow images={images} threadId={threadId} onExpandImage={onExpandImage} />
    </div>
  );
}
