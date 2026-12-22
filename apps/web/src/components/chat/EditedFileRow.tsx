import type { EditorId, ResolvedKeybindingsConfig } from "@synara/contracts";
import type { CSSProperties } from "react";

import { useCopyPathToClipboard } from "~/hooks/useCopyToClipboard";
import { splitRepoRelativePath } from "~/lib/diffTheme";
import { CopyIcon } from "~/lib/icons";

import { MenuItem } from "../ui/menu";
import { DiffStatLabel } from "./DiffStatLabel";
import { OpenInPicker } from "./OpenInPicker";
import { resolveEditedFilePathTargets } from "./editedFilePathActions";
import { useTranslation } from "~/i18n";

interface EditedFileRowProps {
  filePath: string;
  fileKind: string;
  additions: number;
  deletions: number;
  workspaceRoot: string | undefined;
  keybindings?: ResolvedKeybindingsConfig;
  availableEditors?: ReadonlyArray<EditorId>;
  fontSize: CSSProperties["fontSize"];
  onReview: () => void;
}

const MENU_ICON_CLASS_NAME = "size-3.5 shrink-0 text-muted-foreground";
const EDITED_FILE_EDITOR_ORDER: ReadonlyArray<EditorId> = [
  "file-manager",
  "vscode",
  "cursor",
  "webstorm",
  "terminal",
  "iterm",
];

export function EditedFileRow(props: EditedFileRowProps) {
  const { t } = useTranslation();

  const copyPathToClipboard = useCopyPathToClipboard();
  const { absolutePath, relativePath } = resolveEditedFilePathTargets(
    props.filePath,
    props.workspaceRoot,
  );
  const { dir, name } = splitRepoRelativePath(props.filePath);
  const isDeleted = props.fileKind === "deleted";
  const launcherTarget = isDeleted ? null : absolutePath;
  const hasDiffStat = props.additions + props.deletions > 0;

  return (
    <div
      data-edited-file-row="true"
      className="group/edited-file-row flex w-full min-w-0 items-center overflow-hidden bg-transparent transition-colors hover:bg-[var(--color-background-button-secondary-hover)] dark:hover:bg-transparent"
    >
      <button
        type="button"
        aria-label={t("chat:reviewChangesTo", { value0: props.filePath })}
        className="group/file-row flex min-w-0 flex-1 items-center self-stretch bg-transparent py-1.5 pl-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
        onClick={props.onReview}
      >
        <span
          className="font-system-ui flex min-w-0 items-baseline font-normal"
          style={{ fontSize: props.fontSize }}
          title={props.filePath}
        >
          {dir ? (
            <span className="min-w-0 truncate text-muted-foreground underline-offset-2 group-hover/file-row:underline group-focus-visible/file-row:underline">
              {dir}
            </span>
          ) : null}
          <span className="max-w-full shrink-0 truncate text-[var(--color-text-foreground)] underline-offset-2 group-hover/file-row:underline group-focus-visible/file-row:underline">
            {name}
          </span>
        </span>
      </button>

      <div className="grid shrink-0 items-center justify-items-end px-2.5 [&:focus-within_[data-edited-file-stat]]:opacity-0 [&:has([data-popup-open])_[data-edited-file-stat]]:opacity-0">
        {hasDiffStat ? (
          <span
            data-edited-file-stat="true"
            className="font-system-ui pointer-events-none col-start-1 row-start-1 tabular-nums transition-opacity group-hover/edited-file-row:opacity-0"
            style={{ fontSize: props.fontSize }}
          >
            <DiffStatLabel additions={props.additions} deletions={props.deletions} />
          </span>
        ) : null}
        <div className="col-start-1 row-start-1 -mr-1.5 opacity-0 transition-opacity group-hover/edited-file-row:opacity-100 focus-within:opacity-100 pointer-coarse:pointer-events-none [&:has([data-popup-open])]:opacity-100">
          <OpenInPicker
            variant="compact"
            {...(props.keybindings ? { keybindings: props.keybindings } : {})}
            {...(props.availableEditors ? { availableEditors: props.availableEditors } : {})}
            openInTarget={launcherTarget}
            menuEditorOrder={EDITED_FILE_EDITOR_ORDER}
            groupLabel={t("workspace:openFileNamed", { file: props.filePath })}
            menuLabel={t("workspace:openFileOptions", { file: props.filePath })}
            additionalMenuItems={
              <>
                <MenuItem
                  disabled={absolutePath === null}
                  onClick={() => {
                    if (absolutePath) copyPathToClipboard(absolutePath);
                  }}
                >
                  <CopyIcon className={MENU_ICON_CLASS_NAME} />
                  <span>{t("chat:copyAbsolutePath")}</span>
                </MenuItem>
                <MenuItem
                  disabled={relativePath === null}
                  onClick={() => {
                    if (relativePath) copyPathToClipboard(relativePath);
                  }}
                >
                  <CopyIcon className={MENU_ICON_CLASS_NAME} />
                  <span>{t("chat:copyRelativePath")}</span>
                </MenuItem>
              </>
            }
          />
        </div>
      </div>
    </div>
  );
}
