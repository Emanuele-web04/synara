// FILE: FileAttachmentChip.tsx
// Purpose: Renders generic file attachments as compact pills or composer cards.
// Layer: Chat attachment presentation
// Depends on: shared byte formatting, chat attachment types, and compact chip styles.

import { formatBytes } from "@synara/shared/formatBytes";

import { basenameOfPath, getAttachmentIconName } from "~/file-icons";
import { AttachedFileIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { type ChatFileAttachment } from "../../types";
import { COMPOSER_ATTACHMENT_CHIP_CLASS_NAME } from "../composerInlineChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AttachmentCard } from "./AttachmentCard";
import { AttachmentRemoveButton } from "./AttachmentRemoveButton";
import {
  DRAFT_ATTACHMENT_WARNING_DESCRIPTION,
  DraftAttachmentWarningIcon,
} from "./DraftAttachmentWarning";
import { FileEntryIcon } from "./FileEntryIcon";
import { useTranslation, t } from "~/i18n";

type FileAttachmentChipVariant = "pill" | "card";

const MIME_TYPE_LABEL_BY_TYPE: Record<string, string> = {
  "application/gzip": "GZ",
  "application/json": "JSON",
  "application/msword": "DOC",
  "application/pdf": "PDF",
  "application/rtf": "RTF",
  "application/vnd.ms-excel": "XLS",
  "application/vnd.ms-powerpoint": "PPT",
  "application/vnd.ms-word": "DOC",
  "application/vnd.oasis.opendocument.presentation": "ODP",
  "application/vnd.oasis.opendocument.spreadsheet": "ODS",
  "application/vnd.oasis.opendocument.text": "ODT",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/x-7z-compressed": "7Z",
  "application/x-tar": "TAR",
  "application/xml": "XML",
  "application/zip": "ZIP",
  "audio/mpeg": "MP3",
  "image/jpeg": "JPG",
  "text/calendar": "ICS",
  "text/csv": "CSV",
  "text/html": "HTML",
  "text/markdown": "MD",
  "text/plain": "TXT",
  "text/tab-separated-values": "TSV",
  "text/xml": "XML",
};

interface FileAttachmentChipProps {
  file: ChatFileAttachment;
  onRemove?: ((fileId: string) => void) | undefined;
  className?: string;
  nonPersisted?: boolean;
  variant?: FileAttachmentChipVariant;
}

// Builds the short sub-label shown on composer cards, preferring precise
// extensions before MIME fallbacks so long vendor MIME strings never leak into UI.
function fileAttachmentTypeLabel(file: ChatFileAttachment): string {
  const basename = basenameOfPath(file.name).trim();
  const extensionStart = basename.startsWith(".") ? -1 : basename.indexOf(".");
  if (extensionStart > 0 && extensionStart < basename.length - 1) {
    const compoundExtension = basename.slice(extensionStart + 1).toUpperCase();
    if (compoundExtension.length <= 12) {
      return compoundExtension;
    }

    const finalExtension = compoundExtension.split(".").pop();
    if (finalExtension) {
      return finalExtension;
    }
  }

  const mimeType = file.mimeType.trim().toLowerCase();
  const mappedMimeType = MIME_TYPE_LABEL_BY_TYPE[mimeType];
  if (mappedMimeType) {
    return mappedMimeType;
  }

  const mimeSubtype = mimeType.split("/")[1]?.trim();
  if (mimeSubtype && mimeSubtype !== "octet-stream") {
    const fallback = mimeSubtype
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .toUpperCase();
    if (fallback.length > 0 && fallback.length <= 12) {
      return fallback;
    }
  }

  return t("chat:fILE");
}

function fileAttachmentDetail(file: ChatFileAttachment): string {
  const mimeType = file.mimeType.trim() || "Unknown type";
  return `${mimeType} - ${formatBytes(file.sizeBytes)}`;
}

function FileAttachmentPillTrigger({
  file,
  onRemove,
  className,
  nonPersisted,
}: {
  file: ChatFileAttachment;
  onRemove?: ((fileId: string) => void) | undefined;
  className?: string | undefined;
  nonPersisted: boolean;
}) {
  const { t } = useTranslation();

  return (
    <span
      className={cn(
        "group relative",
        COMPOSER_ATTACHMENT_CHIP_CLASS_NAME,
        onRemove ? "pr-6" : "",
        className,
      )}
    >
      <span className="inline-flex h-7 min-w-0 max-w-[16rem] items-center gap-1.5 rounded-full pl-2 pr-2">
        <AttachedFileIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{file.name}</span>
        <span className="shrink-0 text-[var(--color-text-foreground-tertiary)]">
          {formatBytes(file.sizeBytes)}
        </span>
        {nonPersisted ? <DraftAttachmentWarningIcon /> : null}
      </span>
      {onRemove ? (
        <AttachmentRemoveButton
          size="sm"
          placement="center-right"
          label={t("workspace:remove", { value0: file.name })}
          onRemove={() => onRemove(file.id)}
        />
      ) : null}
    </span>
  );
}

// Text attachments (Markdown, plain text) wear the same page glyph as a pasted-text card,
// so a dropped .md and a compacted paste read as the same kind of thing.
const TEXT_ATTACHMENT_ICON_NAMES = new Set(["markdown", "file-text", "page-text"]);

export function FileAttachmentChip({
  file,
  onRemove,
  className,
  nonPersisted: nonPersistedProp,
  variant: variantProp,
}: FileAttachmentChipProps) {
  const nonPersisted = nonPersistedProp ?? false;
  const variant = variantProp ?? "pill";
  const detail = fileAttachmentDetail(file);
  const typeLabel = fileAttachmentTypeLabel(file);
  const trigger =
    variant === "card" ? (
      <AttachmentCard
        className={className}
        icon={
          TEXT_ATTACHMENT_ICON_NAMES.has(getAttachmentIconName(file)) ? (
            <AttachedFileIcon />
          ) : (
            <FileEntryIcon
              pathValue={file.name}
              mimeType={file.mimeType}
              kind="file"
              // Attachment cards keep a calm, uniform glyph: the shared icon tint,
              // not the per-type colors used in the diff/editor file lists.
              colorMode="inherit"
              className="size-5"
            />
          )
        }
        title={file.name}
        subtitle={
          <>
            <span className="truncate uppercase">{typeLabel}</span>
            {nonPersisted ? <DraftAttachmentWarningIcon /> : null}
          </>
        }
        onRemove={onRemove ? () => onRemove(file.id) : undefined}
        removeLabel={`Remove ${file.name}`}
      />
    ) : (
      <FileAttachmentPillTrigger
        file={file}
        onRemove={onRemove}
        className={className}
        nonPersisted={nonPersisted}
      />
    );

  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipPopup side="top" className="max-w-80 whitespace-normal leading-tight">
        <div className="space-y-1">
          <p className="text-ui leading-snug font-medium text-foreground">{file.name}</p>
          <p className="text-ui-sm text-muted-foreground">{detail}</p>
          {nonPersisted ? (
            <p className="text-ui-sm text-amber-600">{DRAFT_ATTACHMENT_WARNING_DESCRIPTION}</p>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
