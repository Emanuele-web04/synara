// FILE: ReplyImageRow.tsx
// Purpose: The pictures of a mate's reply as small previews under its bubble (replyImages.ts takes
//          them out of the words), each with its label under it, opening in the chat's image
//          viewer. A local file loads as the chat's own Markdown images do (GeneratedMarkdownImage:
//          the authorized preview route, its grant, Expand and Download); a remote image as the
//          chat's <img>. A picture that cannot load gives back the reply's link instead.
// Layer: SynMate thread UI
// Exports: ReplyImageRow

import type { ThreadId } from "@synara/contracts";
import { memo, useState } from "react";

import { useExecutionImageSource } from "~/hooks/useExecutionImageSource";
import { useTranslation } from "~/i18n";

import type { ExpandedImagePreview } from "../../chat/ExpandedImagePreview";
import { GeneratedMarkdownImage } from "../../chat/GeneratedMarkdownImage";
import { ChatText } from "./ChatText";
import type { ReplyImage } from "./replyImages";

/** The reply's own link to a picture, in Markdown, drawn by the chat when the picture fails. */
function linkMarkdown(image: ReplyImage): string {
  const label = image.label.replace(/[\\[\]*_`]/g, "\\$&");
  // The destination is already decoded. Encode delimiters before Markdown parses the fallback.
  if (/[\r\n]/.test(image.src)) return label;
  const destination = image.src
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\\", "&#92;");
  return `[${label}](<${destination}>)`;
}

function Fallback({
  image,
  threadId,
}: {
  readonly image: ReplyImage;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  return (
    <span className="reply-image__fallback">
      {image.kind === "attachment" ? (
        <span className="text-ui-sm text-muted-foreground">
          {t("mates:imageUnavailable", { name: image.label })}
        </span>
      ) : (
        <ChatText text={linkMarkdown(image)} threadId={threadId} />
      )}
    </span>
  );
}

/** A remote image or an unnamed attachment: the chat's plain image, as a button to the viewer. */
function PlainImage({
  image,
  threadId,
  onExpandImage,
}: {
  readonly image: ReplyImage;
  readonly threadId: ThreadId;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
}) {
  const { t } = useTranslation();
  const tileUrl = image.thumbnailSrc ?? image.src;
  const { ref, src, error, intrinsicProps, onLoad, onError } = useExecutionImageSource(tileUrl);
  const [failedSrc, setFailedSrc] = useState<string>();
  if (error || failedSrc === tileUrl) return <Fallback image={image} threadId={threadId} />;
  return (
    <button
      type="button"
      className="message-image"
      aria-label={t("chat:preview", { value0: image.label })}
      title={image.label}
      onClick={() => onExpandImage({ images: [{ src: image.src, name: image.label }], index: 0 })}
    >
      <img
        ref={ref}
        src={src}
        alt={image.label}
        loading="lazy"
        width={intrinsicProps.width}
        height={intrinsicProps.height}
        onLoad={onLoad}
        onError={(event) => {
          if (onError(event)) setFailedSrc(tileUrl);
        }}
      />
    </button>
  );
}

export const ReplyImageRow = memo(function ReplyImageRow({
  images,
  threadId,
  onExpandImage,
}: {
  readonly images: readonly ReplyImage[];
  readonly threadId: ThreadId;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="message-images reply-images"
      data-count={images.length > 1 ? "many" : "one"}
      role="group"
      aria-label={t("mates:replyImages")}
    >
      {images.map((image) => (
        <span key={image.key} className="reply-image">
          {image.kind === "local" ? (
            <GeneratedMarkdownImage
              src={image.src}
              alt={image.label}
              cwd={undefined}
              threadId={threadId}
              attachmentId={image.attachmentId}
              onImageExpand={onExpandImage}
              expandAriaLabel={t("chat:preview", { value0: image.label })}
              fallback={<Fallback image={image} threadId={threadId} />}
            />
          ) : (
            <PlainImage image={image} threadId={threadId} onExpandImage={onExpandImage} />
          )}
          {/* Hidden by thread.css after a fallback, whose link already says it. */}
          <span className="reply-image__label text-ui-xs text-muted-foreground" aria-hidden>
            {image.label}
          </span>
        </span>
      ))}
    </div>
  );
});
