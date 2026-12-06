// FILE: ComposerBranchMismatchBanner.tsx
// Purpose: Floating Codex-style notice explaining that sending from a settled
//          local thread will resume on the directory's current branch.
// Layer: Chat composer UI
// Exports: ComposerBranchMismatchBanner

import { ArrowRightIcon, TriangleAlertIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ComposerStackedPanel } from "./ComposerStackedPanel";
import { COMPOSER_NOTICE_CONTENT_CLASS_NAME } from "./composerStackedPanelStyles";
import { useTranslation } from "~/i18n";

export function ComposerBranchMismatchBanner({
  threadBranch,
  currentBranch,
}: {
  threadBranch: string;
  currentBranch: string;
}) {
  const { t } = useTranslation();

  return (
    <ComposerStackedPanel
      detached
      className={cn(COMPOSER_NOTICE_CONTENT_CLASS_NAME, "flex items-center gap-3")}
      data-testid="composer-branch-mismatch-warning"
      role="status"
    >
      <TriangleAlertIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui-sm leading-5 font-medium text-foreground">
          {t("chat:sendingAMessageWillMoveThisThreadToThe")}
        </p>
        <div className="mt-0.5 flex min-w-0 items-center gap-2 text-ui-sm leading-5">
          <code
            className="max-w-[40%] truncate text-[var(--color-text-foreground-tertiary)]"
            title={t("chat:threadBranchTitle", { branch: threadBranch })}
          >
            {threadBranch}
          </code>
          <ArrowRightIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-[var(--color-text-foreground-tertiary)]"
          />
          <code
            className="min-w-0 truncate font-medium text-foreground"
            title={t("chat:currentBranchTitle", { branch: currentBranch })}
          >
            {currentBranch}
          </code>
        </div>
      </div>
    </ComposerStackedPanel>
  );
}
