// FILE: ImportStep.tsx
// Purpose: Onboarding step that brings Codex and Claude Code work into Synara: how many
//          projects were found and where (one tile per account and store), a preview of
//          the recent ones, and a one-click import of those with progress in place.
//          "Choose which" opens the full Import projects dialog.
// Layer: Web UI component (onboarding)

import type { ProjectImportProject } from "@synara/contracts";
import { useState } from "react";

import { ProviderIcon } from "~/components/ProviderIcon";
import { Button } from "~/components/ui/button";
import { CheckboxCheckGlyph } from "~/components/ui/checkbox";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import {
  isProjectImportLinkOnly,
  pendingProjectImportCount,
  projectImportAccountName,
  recommendedProjectImportPicks,
  type ProjectImportScope,
} from "~/projectImport/logic";
import { ProjectImportRunStatus } from "~/projectImport/ProjectImportRunStatus";
import {
  prepareProjectImportQueue,
  useProjectImportRun,
} from "~/projectImport/useProjectImportRun";
import { OnboardingScreen } from "../OnboardingScreen";
import { ONBOARDING_STAGE_CARD_CLASS_NAME } from "../stage/stageTokens";
import type { OnboardingImportScanState } from "../useOnboardingImportScan";

const PREVIEW_LIMIT = 4;

export function ImportStep(props: {
  readonly number: string;
  readonly onMac: boolean;
  /** "Three", "12": how the tour writes counts in its statements. */
  readonly amount: (count: number) => string;
  readonly scan: OnboardingImportScanState;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onChooseWhich: () => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [started, setStarted] = useState(false);
  const run = useProjectImportRun({
    onBusyChange: props.onBusyChange,
    onFinished: () => void props.scan.rescan(),
  });
  // Frozen at the first import so a rescan does not reshuffle what was just imported.
  const [batch, setBatch] = useState<readonly ProjectImportProject[] | null>(null);

  const result = props.scan.result;
  const projects = result?.projects ?? [];
  const sources = (result?.sources ?? []).filter((source) => source.enabled);
  // Tiles only for the stores that hold something (or could not be read).
  const sourceTiles = sources.filter((source) => source.sessionCount > 0 || source.error);
  const scope: ProjectImportScope = {
    sources: new Set(sources.map((source) => source.providerInstanceId)),
    includeArchived: false,
  };
  const recommended = batch ?? projects.filter((project) => project.recommended);
  const older = projects.filter(
    (project) =>
      !project.recommended &&
      (project.importedCount < project.threadCount || isProjectImportLinkOnly(project)),
  );
  const searching = props.scan.scan === "idle" || props.scan.scan === "scanning";
  const finished = started && !run.running;

  const importRecent = () => {
    const projectsToImport = recommended;
    setBatch(projectsToImport);
    setStarted(true);
    void run.run((isStopped) =>
      prepareProjectImportQueue({
        projects: projectsToImport,
        picks: recommendedProjectImportPicks(projectsToImport),
        loadedThreads: (project) => project.threads,
        scope,
        relinkedRoots: {},
        isStopped,
        t,
      }),
    );
  };

  const chooseWhich = {
    label: t("onboarding:importChooseWhich"),
    onClick: props.onChooseWhich,
    disabled: run.running,
  };
  const notNow = (
    <Button
      shape="capsule"
      size="lg"
      variant="outline"
      className="bg-background/70 px-4"
      disabled={run.running}
      onClick={props.onNext}
    >
      {t("common:notNow")}
    </Button>
  );
  const chooseWhichButton = (
    <Button
      shape="capsule"
      size="lg"
      variant="outline"
      className="bg-background/70 px-4"
      disabled={chooseWhich.disabled}
      onClick={chooseWhich.onClick}
    >
      {chooseWhich.label}
    </Button>
  );

  const primary = searching
    ? { label: t("git:continue"), onClick: props.onNext }
    : finished
      ? { label: t("git:continue"), onClick: props.onNext }
      : recommended.length > 0
        ? {
            label: t("onboarding:importRecent", { count: recommended.length }),
            onClick: importRecent,
            busy: run.running,
          }
        : chooseWhich;
  const actionsExtra = searching ? null : finished ? (
    <>
      {run.retryable.length > 0 ? (
        <Button
          shape="capsule"
          size="lg"
          variant="outline"
          className="bg-background/70 px-4"
          onClick={() => void run.retry()}
        >
          {t("workspace:projectImport_retryFailed", { count: run.retryable.length })}
        </Button>
      ) : null}
      {chooseWhichButton}
    </>
  ) : recommended.length > 0 ? (
    <>
      {chooseWhichButton}
      {notNow}
    </>
  ) : (
    notNow
  );

  const remainingRecent = Math.max(0, recommended.length - PREVIEW_LIMIT);
  const previewNote = [
    remainingRecent > 0 ? t("onboarding:importMoreRecent", { count: remainingRecent }) : null,
    older.length > 0 ? t("onboarding:importOlderNotSelected", { count: older.length }) : null,
  ].filter((part) => part !== null);

  return (
    <OnboardingScreen
      number={props.number}
      lead={t("onboarding:importLead")}
      statement={
        searching
          ? t(props.onMac ? "onboarding:importSearchingMac" : "onboarding:importSearchingComputer")
          : t(props.onMac ? "onboarding:importFoundMac" : "onboarding:importFoundComputer", {
              count: projects.length,
              amount: props.amount(projects.length),
            })
      }
      description={t("onboarding:importDescription")}
      secondary={{ label: t("common:app_back"), onClick: props.onBack, disabled: run.running }}
      primary={primary}
      actionsExtra={actionsExtra}
      stageClassName="bg-background/85"
    >
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-8 pt-10 pb-10">
        {searching ? (
          <div className="grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-[104px] rounded-[14px]" />
            ))}
          </div>
        ) : (
          <>
            <ul
              aria-label={t("workspace:projectImport_sources")}
              className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(200px,1fr))]"
            >
              {sourceTiles.map((source) => (
                <li
                  key={source.providerInstanceId}
                  className={cn(
                    "flex min-w-0 flex-col gap-1.5 p-4",
                    ONBOARDING_STAGE_CARD_CLASS_NAME,
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2 text-ui-sm text-muted-foreground">
                    <ProviderIcon provider={source.provider} className="size-3.5 shrink-0" />
                    <span className="truncate">{projectImportAccountName(source)}</span>
                  </span>
                  <span className="text-ui-lg font-medium text-foreground tabular-nums">
                    {t("workspace:projectImport_conversationCount", {
                      count: source.sessionCount,
                    })}
                  </span>
                  <span
                    className="truncate text-ui-sm text-muted-foreground"
                    title={source.sourceHome}
                  >
                    {source.error ?? source.sourceHome}
                  </span>
                </li>
              ))}
            </ul>
            {recommended.length > 0 ? (
              <div className={cn("p-2", ONBOARDING_STAGE_CARD_CLASS_NAME)}>
                <ul aria-label={t("onboarding:importRecentProjects")}>
                  {recommended.slice(0, PREVIEW_LIMIT).map((project) => (
                    <li key={project.key} className="flex items-center gap-3 px-3 py-2.5">
                      <span
                        aria-hidden
                        className="flex size-4 shrink-0 items-center justify-center rounded-[.25rem] bg-primary text-primary-foreground"
                      >
                        <CheckboxCheckGlyph />
                      </span>
                      <span className="w-44 shrink-0 truncate text-ui font-medium text-foreground">
                        {project.title}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-ui-sm text-muted-foreground"
                        title={project.workspaceRoot}
                      >
                        {project.workspaceRoot}
                      </span>
                      <span className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">
                        {t("workspace:projectImport_chatCount", {
                          count: pendingProjectImportCount(project, scope),
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
                {previewNote.length > 0 ? (
                  <p className="px-3 pt-1 pb-2 ps-10 text-ui-sm text-muted-foreground">
                    {previewNote.join(" · ")}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-ui text-muted-foreground">
                {t("onboarding:importNothingRecent", { count: older.length })}
              </p>
            )}
            <ProjectImportRunStatus run={run} />
            <p className="text-ui-sm text-muted-foreground">{t("onboarding:importLater")}</p>
          </>
        )}
      </div>
    </OnboardingScreen>
  );
}
