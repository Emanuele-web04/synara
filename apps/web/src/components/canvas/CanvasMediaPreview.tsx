import type { CanvasArtifactItem, CanvasAttachmentItem, CanvasMediaItem } from "@synara/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useExecutionImageSource } from "~/hooks/useExecutionImageSource";
import { useInViewport } from "~/hooks/useInViewport";
import { useTheme } from "~/hooks/useTheme";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { GlobeIcon } from "~/lib/icons";
import type { PDFDocumentProxy } from "~/lib/pdf/pdfEngine";
import type { PdfPageIntrinsicSize } from "~/lib/pdf/pdfZoom";
import { usePdfDocument } from "~/lib/pdf/usePdfDocument";
import { usePdfPageRender } from "~/lib/pdf/usePdfPageRender";
import { toAttachmentPreviewUrl, toAttachmentThumbnailUrl } from "~/lib/wsHttpUrl";
import { ArtifactThumbnail } from "../artifacts/ArtifactThumbnail";
import { useArtifactPage } from "../artifacts/useArtifactPage";
import { FileEntryIcon } from "../chat/FileEntryIcon";
import { PdfFilePreview } from "../PdfFilePreview";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import type { LibrarySheet, LibraryView } from "./CanvasLibraryCard";

const PDF_COVER_WIDTH = 240;

export const mediaTitle = (item: CanvasMediaItem) =>
  item.kind === "artifact" ? item.visual.title : item.title;

export const mediaSheet = (item: CanvasMediaItem): LibrarySheet =>
  item.kind === "pdf" || (item.kind === "artifact" && !isDesktopPresentation) ? "page" : "wide";

export const attachmentUrl = (item: CanvasAttachmentItem) =>
  toAttachmentPreviewUrl(`/attachments/${encodeURIComponent(item.id)}`);

function AttachmentIcon({ name }: { name: string }) {
  const { resolvedTheme } = useTheme();
  return (
    <span className="grid size-full place-items-center">
      <FileEntryIcon
        pathValue={name}
        kind="file"
        theme={resolvedTheme}
        className="size-6 opacity-70"
      />
    </span>
  );
}

function ArtifactCover({ item, visible }: { item: CanvasArtifactItem; visible: boolean }) {
  const { preview, title } = useArtifactPage(item.threadId, item.id, item.visual, visible);
  return <ArtifactThumbnail title={title} html={visible ? preview.data : undefined} />;
}

function ImageCover({ item }: { item: CanvasAttachmentItem }) {
  const { ref, src, error, onLoad, onError } = useExecutionImageSource(
    toAttachmentThumbnailUrl(item.id) ?? attachmentUrl(item),
  );
  const [failed, setFailed] = useState(false);
  if (error || failed) return <AttachmentIcon name={item.title} />;
  return (
    <img
      ref={ref}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className="size-full object-cover object-top"
      onLoad={onLoad}
      onError={(event) => {
        if (onError(event)) setFailed(true);
      }}
    />
  );
}

function PdfCoverPage({
  document,
  pageSize,
}: {
  document: PDFDocumentProxy;
  pageSize: PdfPageIntrinsicSize;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  usePdfPageRender({
    document,
    pageNumber: 1,
    scale: PDF_COVER_WIDTH / pageSize.width,
    isActive: true,
    canvasRef,
    textLayerRef,
  });
  return <canvas ref={canvasRef} className="block h-auto! w-full! bg-white" />;
}

function PdfCover({ item }: { item: CanvasAttachmentItem }) {
  const { document, firstPageSize } = usePdfDocument(attachmentUrl(item));
  if (!document || !firstPageSize) return <AttachmentIcon name={item.title} />;
  return <PdfCoverPage document={document} pageSize={firstPageSize} />;
}

export function CanvasMediaPreview({ item, view }: { item: CanvasMediaItem; view: LibraryView }) {
  const host = useRef<HTMLSpanElement>(null);
  const visible = useInViewport(host);
  const [seen, setSeen] = useState(visible);
  if (visible && !seen) setSeen(true);
  const grid = view === "grid";
  return (
    <span ref={host} aria-hidden="true" className="relative block size-full overflow-hidden">
      {item.kind === "artifact" ? (
        grid ? (
          <ArtifactCover item={item} visible={visible} />
        ) : (
          <span className="grid size-full place-items-center text-muted-foreground">
            <GlobeIcon className="size-5" />
          </span>
        )
      ) : item.kind === "image" ? (
        <ImageCover item={item} />
      ) : grid && seen ? (
        <PdfCover item={item} />
      ) : (
        <AttachmentIcon name={item.title} />
      )}
    </span>
  );
}

export function CanvasPdfDialog({
  item,
  onClose,
}: {
  item: CanvasAttachmentItem;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="h-[86vh] max-w-5xl overflow-hidden">
        <DialogTitle className="sr-only">
          {t("workspace:canvasOpenWork", { title: item.title })}
        </DialogTitle>
        <PdfFilePreview
          filePath={item.title}
          previewUrl={attachmentUrl(item)}
          cwd={null}
          openInTarget={null}
          className="[&>:first-child]:pe-12"
        />
      </DialogPopup>
    </Dialog>
  );
}
