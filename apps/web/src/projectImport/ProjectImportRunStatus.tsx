// FILE: ProjectImportRunStatus.tsx
// Purpose: Progress line and failure list of an import run. The failure list has its own
//          bounded scroll, so a long batch of errors never pushes the actions out of view.
// Layer: Web UI (project import)

import { useTranslation } from "~/i18n";
import { CheckIcon, LoaderCircleIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { useProjectImportRun } from "./useProjectImportRun";

export function ProjectImportRunStatus(props: {
  readonly run: ReturnType<typeof useProjectImportRun>;
  readonly className?: string;
}) {
  const { t } = useTranslation();
  const { progress, running, stopRequested, completed, failures, error } = props.run;
  if (!progress && failures.length === 0 && !error) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", props.className)}>
      {progress ? (
        <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-2 text-ui">
          {running ? (
            <>
              <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin" aria-hidden />
              <span className="shrink-0">
                {stopRequested
                  ? t("workspace:stoppingAfterThisConversation")
                  : progress.current === null
                    ? t("workspace:projectImport_preparing")
                    : t("workspace:importingOf", {
                        value0: progress.current,
                        value1: progress.total,
                      })}
              </span>
              {progress.title ? (
                <span className="min-w-0 truncate text-ui-sm text-muted-foreground">
                  {progress.title}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
              <span className="min-w-0 truncate">
                {completed.size} {t("workspace:importedOrAlreadyPresent")}
                {stopRequested
                  ? t("workspace:importStoppedRemainingSelectionsAreReadyToContinue")
                  : "."}
              </span>
            </>
          )}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      {failures.length > 0 ? (
        <ul
          aria-label={t("workspace:importFailures")}
          className="max-h-[min(6rem,18dvh)] min-h-0 space-y-1 overflow-y-auto overscroll-contain pe-1 text-ui-sm text-destructive"
        >
          {failures.map((failure) => (
            <li key={failure.key} className="break-words">
              <span className="font-medium">{failure.title}</span>: {failure.error}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
