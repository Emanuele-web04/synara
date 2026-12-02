// FILE: ProjectImportSourcesRail.tsx
// Purpose: One row per account (provider instance) with the history store it was read
//          from and its conversation count. The checkboxes filter the project list and
//          the import; a disabled account offers to be enabled instead. A store whose
//          copies may continue with another account offers that choice.
// Layer: Web UI (project import)

import {
  PROJECT_IMPORT_SOURCE_SESSION_LIMIT,
  type ProjectImportSourceSummary,
  type ProviderInstanceId,
} from "@synara/contracts";

import { ProviderIcon } from "~/components/ProviderIcon";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { useTranslation } from "~/i18n";
import { LoaderCircleIcon } from "~/lib/icons";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import {
  hasProjectImportDestinationChoice,
  projectImportAccountName,
  type ProjectImportDestinations,
} from "./logic";
import { ProjectImportDestinationMenu } from "./ProjectImportDestinationMenu";

export function ProjectImportSourcesRail(props: {
  readonly sources: readonly ProjectImportSourceSummary[];
  readonly checked: ReadonlySet<string>;
  readonly onCheckedChange: (providerInstanceId: string, checked: boolean) => void;
  /** Applies to every conversation imported from that store in this run. */
  readonly destinations: ProjectImportDestinations;
  readonly onDestinationChange: (
    sourceInstanceId: ProviderInstanceId,
    destinationInstanceId: ProviderInstanceId,
  ) => void;
  readonly onEnable: ((source: ProjectImportSourceSummary) => void) | undefined;
  readonly enabling: string | null;
  readonly scanning: boolean;
  readonly scannedAt: string | null;
  readonly onRefresh: () => void;
  readonly disabled: boolean;
  readonly className?: string;
}) {
  const { t } = useTranslation();
  return (
    <aside
      aria-label={t("workspace:projectImport_sources")}
      className={cn("flex min-h-0 flex-col", props.className)}
    >
      <p className="shrink-0 px-5 pt-4 pb-2 text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("workspace:projectImport_sources")}
      </p>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-2.5 pb-2">
        {props.sources.map((source) => {
          const name = projectImportAccountName(source);
          const checked = source.enabled && props.checked.has(source.providerInstanceId);
          return (
            <li
              key={source.providerInstanceId}
              className="flex items-center gap-3 rounded-xl px-2.5 py-2 hover:bg-foreground/[0.04]"
            >
              <Checkbox
                aria-label={name}
                checked={checked}
                disabled={props.disabled || !source.enabled}
                onCheckedChange={(next) => props.onCheckedChange(source.providerInstanceId, next)}
              />
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]"
              >
                <ProviderIcon provider={source.provider} className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    "block truncate text-ui",
                    source.enabled ? "text-foreground" : "text-muted-foreground",
                  )}
                  title={name}
                >
                  {name}
                </span>
                <SourceDetail
                  source={source}
                  enabling={props.enabling === source.providerInstanceId}
                  onEnable={props.onEnable}
                  disabled={props.disabled}
                />
                {hasProjectImportDestinationChoice(source) ? (
                  <ProjectImportDestinationMenu
                    provider={source.provider}
                    destinations={source.destinations}
                    value={
                      props.destinations.get(source.providerInstanceId) ?? source.providerInstanceId
                    }
                    onValueChange={(destination) =>
                      props.onDestinationChange(source.providerInstanceId, destination)
                    }
                    disabled={props.disabled}
                  />
                ) : null}
              </span>
              {source.enabled ? (
                <span className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">
                  {source.sessionCount}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex shrink-0 items-center gap-1.5 border-t border-foreground/8 px-5 py-3 text-ui-sm text-muted-foreground">
        {props.scanning ? (
          <>
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
            <span>{t("workspace:findingProjects")}</span>
          </>
        ) : (
          <>
            {props.scannedAt ? (
              <span className="truncate">
                {t("workspace:projectImport_scanned", {
                  value0: formatRelativeTimeAgo(props.scannedAt),
                })}
              </span>
            ) : null}
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-ui-sm text-foreground sm:h-auto sm:text-ui-sm"
              disabled={props.disabled}
              onClick={props.onRefresh}
            >
              {t("workspace:projectImport_refresh")}
            </Button>
          </>
        )}
      </div>
    </aside>
  );
}

function SourceDetail(props: {
  readonly source: ProjectImportSourceSummary;
  readonly enabling: boolean;
  readonly onEnable: ((source: ProjectImportSourceSummary) => void) | undefined;
  readonly disabled: boolean;
}) {
  const { t, formatLocale } = useTranslation();
  const { source } = props;
  if (!source.enabled) {
    return (
      <span className="flex items-center gap-1 text-ui-sm text-warning">
        <span className="truncate">{t("workspace:projectImport_accountDisabled")}</span>
        {props.onEnable ? (
          <>
            <span aria-hidden>·</span>
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-ui-sm text-warning sm:h-auto sm:text-ui-sm"
              disabled={props.disabled || props.enabling}
              onClick={() => props.onEnable?.(source)}
            >
              {t("workspace:projectImport_enable")}
            </Button>
          </>
        ) : null}
      </span>
    );
  }
  if (source.error) {
    return (
      <span
        role="alert"
        className="block truncate text-ui-sm text-destructive"
        title={source.error}
      >
        {source.error}
      </span>
    );
  }
  const notes = [
    source.sharedWith.length > 0
      ? t("workspace:projectImport_sameHistoryAs", { value0: source.sharedWith.join(", ") })
      : null,
    source.truncated
      ? t("workspace:projectImport_newestOnly", {
          value0: new Intl.NumberFormat(formatLocale).format(PROJECT_IMPORT_SOURCE_SESSION_LIMIT),
        })
      : null,
  ].filter((note) => note !== null);
  return (
    <span className="block truncate text-ui-sm text-muted-foreground" title={source.sourceHome}>
      {[source.sourceHome, ...notes].join(" · ")}
    </span>
  );
}
