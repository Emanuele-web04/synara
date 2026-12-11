import { Fragment, type ReactNode } from "react";

import { basenameOfPath } from "~/file-icons";
import {
  ChevronRightIcon,
  Redo2Icon,
  ResetIcon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
} from "~/lib/icons";
import type { CodeEditHistoryState } from "~/components/codeEditor/codeEditHistory";
import { cn } from "~/lib/utils";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME, ChatHeaderIconButton } from "./chatHeaderControls";
import { useTranslation } from "~/i18n";

export function workspaceFileEditorBreadcrumbSegments(
  workspaceRoot: string | null,
  filePath: string,
): { prefixSegments: ReadonlyArray<{ name: string; key: string }>; fileSegment: string } {
  const projectName = workspaceRoot ? basenameOfPath(workspaceRoot) : null;
  const relativeSegments = filePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  const segments = projectName ? [projectName, ...relativeSegments] : relativeSegments;
  return {
    prefixSegments: segments.slice(0, -1).map((name, index) => ({
      name,
      key: segments.slice(0, index + 1).join("/"),
    })),
    fileSegment: segments.at(-1) ?? filePath,
  };
}

interface WorkspaceFileEditorHistoryActionsProps {
  history: CodeEditHistoryState;
  canRevert: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRevert: () => void;
}

export function WorkspaceFileEditorHistoryActions(props: WorkspaceFileEditorHistoryActionsProps) {
  const { t } = useTranslation();

  return (
    <>
      <ChatHeaderIconButton
        type="button"
        tone="plain"
        label={t("workspace:toast_undo")}
        title={t("workspace:toast_undo")}
        disabled={!props.history.canUndo}
        onClick={props.onUndo}
      >
        <Undo2Icon aria-hidden="true" className="size-3.5" />
      </ChatHeaderIconButton>
      <ChatHeaderIconButton
        type="button"
        tone="plain"
        label={t("workspace:redo")}
        title={t("workspace:redo")}
        disabled={!props.history.canRedo}
        onClick={props.onRedo}
      >
        <Redo2Icon aria-hidden="true" className="size-3.5" />
      </ChatHeaderIconButton>
      <ChatHeaderIconButton
        type="button"
        tone="plain"
        label={t("workspace:revertAllChanges")}
        title={t("workspace:revertAllChanges")}
        disabled={!props.canRevert}
        onClick={props.onRevert}
      >
        <ResetIcon aria-hidden="true" className="size-3.5" />
      </ChatHeaderIconButton>
    </>
  );
}

interface WorkspaceFileEditorHeaderProps {
  workspaceRoot: string | null;
  filePath: string;
  title: string;
  dirty: boolean;
  saving: boolean;
  canSave: boolean;
  actions?: ReactNode;
  onSave: () => void;
  onClose: () => void;
}

export function WorkspaceFileEditorHeader(props: WorkspaceFileEditorHeaderProps) {
  const { t } = useTranslation();

  const { fileSegment, prefixSegments } = workspaceFileEditorBreadcrumbSegments(
    props.workspaceRoot,
    props.filePath,
  );

  return (
    <div
      className={cn(
        "@container/header-actions flex h-10 w-full shrink-0 items-center gap-2 px-3",
        CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
      )}
    >
      <nav
        aria-label={t("workspace:workspaceFilePreviewHeader_filePath")}
        className="flex min-w-0 flex-1 items-center text-ui leading-none"
      >
        <span className="flex min-w-0 shrink-[9999] items-center overflow-hidden">
          {prefixSegments.map((segment) => (
            <Fragment key={segment.key}>
              <span className="truncate text-[var(--color-text-foreground-tertiary)]">
                {segment.name}
              </span>
              <ChevronRightIcon
                aria-hidden="true"
                className="mx-0.5 size-3 shrink-0 text-[var(--color-text-foreground-tertiary)]"
              />
            </Fragment>
          ))}
        </span>
        <span
          className="min-w-0 shrink truncate font-medium text-foreground"
          title={props.filePath}
        >
          {fileSegment}
        </span>
        {props.dirty ? (
          <span
            aria-label={t("workspace:unsavedChanges")}
            title={t("workspace:unsavedChanges")}
            className="ml-2 size-1.5 shrink-0 rounded-full bg-[var(--color-text-accent)]"
          />
        ) : null}
      </nav>

      <span className="shrink-0 text-ui-sm text-[var(--color-text-foreground-tertiary)]">
        {props.title}
      </span>

      <span role="status" className="shrink-0 text-ui-sm text-muted-foreground">
        {props.saving
          ? t("common:saving2")
          : props.dirty
            ? t("workspace:unsavedChanges")
            : t("workspace:saved")}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {props.actions}
        <Button
          type="button"
          size="xs"
          variant="chrome-outline"
          className="!h-7 shrink-0 rounded-lg"
          disabled={!props.canSave || props.saving}
          onClick={props.onSave}
        >
          {props.saving ? t("common:saving2") : t("computer:form_save")}
        </Button>
        <ChatHeaderIconButton
          type="button"
          tone="plain"
          label={t("workspace:closeEditor")}
          title={t("workspace:closeEditor")}
          onClick={props.onClose}
        >
          <XIcon aria-hidden="true" className="size-3.5" />
        </ChatHeaderIconButton>
      </div>
    </div>
  );
}

interface WorkspaceFileEditorDiscardDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function WorkspaceFileEditorDiscardDialog(props: WorkspaceFileEditorDiscardDialogProps) {
  const { t } = useTranslation();

  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            {t("common:form_cancel")}
          </AlertDialogClose>
          <Button variant="destructive" size="sm" onClick={props.onConfirm}>
            {props.confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

interface WorkspaceFileEditorNoticeBarProps {
  message: string;
  /** Trailing controls (Reload/Overwrite, Dismiss). */
  actions?: ReactNode;
  /** `alert` for save failures the user must resolve; `status` for advisory notices. */
  role?: "alert" | "status";
}

/** The editor's full-width notice strip under the header: one line, an icon, trailing actions. */
export function WorkspaceFileEditorNoticeBar(props: WorkspaceFileEditorNoticeBarProps) {
  return (
    <div
      role={props.role ?? "alert"}
      className="flex shrink-0 items-center gap-2 border-b border-border bg-[var(--color-background-elevated-secondary)] px-3 py-1.5"
    >
      <TriangleAlertIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-[var(--color-warning)]"
      />
      <p className="min-w-0 flex-1 truncate text-ui-sm text-foreground" title={props.message}>
        {props.message}
      </p>
      {props.actions}
    </div>
  );
}

interface WorkspaceFileEditorConflictBarProps {
  message: string;
  conflict: boolean;
  onReload: () => void;
  onOverwrite: () => void;
}

export function WorkspaceFileEditorConflictBar(props: WorkspaceFileEditorConflictBarProps) {
  const { t } = useTranslation();

  return (
    <WorkspaceFileEditorNoticeBar
      message={props.message}
      actions={
        <>
          <Button
            type="button"
            size="xs"
            variant="chrome-outline"
            className="!h-6 shrink-0 rounded-md text-ui-sm"
            onClick={props.onReload}
          >
            {t("workspace:reloadFromDisk")}
          </Button>
          {props.conflict ? (
            <Button
              type="button"
              size="xs"
              variant="chrome-outline"
              className="!h-6 shrink-0 rounded-md text-ui-sm"
              onClick={props.onOverwrite}
            >
              {t("common:overwrite")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
