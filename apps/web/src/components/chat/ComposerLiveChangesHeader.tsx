import { useTranslation } from "~/i18n";

import { ChangesIcon } from "~/lib/icons";
import { ComposerCapsule } from "./ComposerCapsule";
import { COMPOSER_STACKED_PANEL_ICON_CLASS_NAME } from "./composerStackedPanelStyles";
import { DiffStatLabel } from "./DiffStatLabel";

interface ComposerLiveChangesHeaderProps {
  fileCount: number | null;
  additions: number;
  deletions: number;
  // Explicit `| undefined` (not just `?`) so callers can pass a conditionally-absent
  // handler under exactOptionalPropertyTypes; the capsule is static when omitted.
  onReview?: (() => void) | undefined;
}

export function ComposerLiveChangesHeader({
  fileCount,
  additions,
  deletions,
  onReview,
}: ComposerLiveChangesHeaderProps) {
  const { t } = useTranslation();

  if (fileCount === 0) {
    return null;
  }
  const filesLabel =
    fileCount === null
      ? t(onReview ? "chat:reviewFilesChanged" : "chat:filesChanged")
      : t(onReview ? "chat:reviewFilesChangedCount" : "chat:filesChangedCount", {
          count: fileCount,
        });

  return (
    <ComposerCapsule
      icon={<ChangesIcon className={COMPOSER_STACKED_PANEL_ICON_CLASS_NAME} />}
      title={filesLabel}
      onClick={onReview}
      testId="composer-live-changes"
    >
      {t("git:panel_changes")}
      {additions + deletions > 0 ? (
        <span className="ml-1.5 tabular-nums">
          <DiffStatLabel additions={additions} deletions={deletions} />
        </span>
      ) : null}
    </ComposerCapsule>
  );
}
