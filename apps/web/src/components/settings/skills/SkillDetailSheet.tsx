// FILE: SkillDetailSheet.tsx
// Purpose: Read-only detail view for a grouped skill, including every on-disk copy.
// Layer: Settings UI components

import { lazy, Suspense, useState } from "react";
import { formatBytes } from "@synara/shared/formatBytes";
import { useQuery } from "@tanstack/react-query";

import { skillContentQueryOptions } from "~/lib/skillsReactQuery";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyTextButton } from "~/components/ui/copyTextButton";
import { Skeleton } from "~/components/ui/skeleton";
import {
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";

import {
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  formatSkillOriginLabel,
  type SkillManagerEntry,
} from "../skillsSettingsModel";
import { useTranslation } from "~/i18n";

const SkillComparison = lazy(() => import("./SkillComparison"));

function CopyRow(props: {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly copy: SkillManagerEntry["copies"][number];
}) {
  const { t } = useTranslation();
  return (
    <div className="relative">
      <button
        type="button"
        aria-pressed={props.selected}
        onClick={props.onSelect}
        className="block w-full rounded-xl border border-border p-3 pr-10 text-left text-ui hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-ring aria-pressed:bg-muted"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-foreground">
            {formatSkillOriginLabel(props.copy.origin)}
          </span>
          {!props.copy.visible ? (
            <Badge variant="outline" size="sm">
              {t("settings:skillsManager_hidden")}
            </Badge>
          ) : (
            <Badge variant={props.copy.active ? "success" : "outline"} size="sm">
              {props.copy.active
                ? t("settings:skillsManager_active")
                : t("settings:skillsManager_shadowed")}
            </Badge>
          )}
          {props.copy.scope === "project" ? (
            <Badge variant="outline" size="sm">
              {t("settings:skillsManager_project")}
            </Badge>
          ) : null}
          {props.copy.link === "symlink" ? (
            <Badge variant="outline" size="sm">
              {t("settings:skillsManager_symlink")}
            </Badge>
          ) : null}
          {!props.copy.writable ? (
            <Badge variant="outline" size="sm">
              {t("settings:skillsManager_readOnly")}
            </Badge>
          ) : null}
        </span>
        <span className="mt-1 block break-all font-mono text-ui-sm text-muted-foreground">
          {props.copy.path}
        </span>
      </button>
      <div className="absolute right-2 top-2">
        <CopyTextButton text={props.copy.directory} label={props.copy.directory} iconOnly />
      </div>
      {props.copy.issues.length > 0 ? (
        <ul className="mt-2 space-y-1 text-ui-sm text-warning">
          {props.copy.issues.map((issue) => (
            <li key={`${issue.code}:${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SkillDetailSheet(props: {
  readonly entry: SkillManagerEntry | null;
  readonly canReveal: boolean;
  readonly onSelect: (copy: SkillManagerEntry["copies"][number]) => void;
  readonly cwd: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onReveal: () => void;
}) {
  const { t } = useTranslation();
  const [compare, setCompare] = useState(false);
  const primary = props.entry?.primaryCopy;
  const path = primary?.readable === false ? null : (primary?.path ?? null);
  const canCompare =
    path && props.entry?.copies.some((copy) => copy.readable !== false && copy.id !== primary?.id);
  const contentQuery = useQuery(
    skillContentQueryOptions({
      cwd: props.cwd,
      path,
      instanceId: primary?.providerInstanceId,
      enabled: props.open,
    }),
  );

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup
        side="right"
        variant="inset"
        className={compare && canCompare ? "sm:w-[92vw] sm:max-w-6xl" : "sm:max-w-lg"}
      >
        <SheetHeader>
          <SheetTitle>
            {props.entry?.displayName ?? t("settings:skillsManager_detailTitle")}
          </SheetTitle>
          <SheetDescription>
            {props.entry?.primaryCopy?.description ?? props.entry?.description}
          </SheetDescription>
        </SheetHeader>
        <SheetPanel className="space-y-4">
          {props.entry ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-medium">{t("settings:skillsManager_copiesTitle")}</h3>
                {canCompare && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={compare}
                    onClick={() => setCompare(!compare)}
                  >
                    {t("settings:skillsManager_compare")}
                  </Button>
                )}
              </div>
              <div className={compare && canCompare ? "grid gap-2 sm:grid-cols-2" : "space-y-2"}>
                {props.entry.copies.map((copy) => (
                  <CopyRow
                    key={copy.id}
                    selected={copy.id === props.entry?.primaryCopy?.id}
                    onSelect={() => props.onSelect(copy)}
                    copy={copy}
                  />
                ))}
              </div>
            </div>
          ) : null}
          {primary?.readable === false ? (
            <p className="text-ui-sm text-muted-foreground">
              {t("settings:skillsManager_previewUnavailable")}
            </p>
          ) : contentQuery.isLoading ? (
            <Skeleton className="h-40 w-full rounded-xl" />
          ) : contentQuery.isError ? (
            <p className="text-ui-sm text-destructive">
              {t("settings:skillsManager_detailLoadFailed")}
            </p>
          ) : compare && canCompare && props.entry && contentQuery.data ? (
            <Suspense fallback={<Skeleton className="h-56" />}>
              <SkillComparison
                entry={props.entry}
                cwd={props.cwd}
                contents={contentQuery.data.contents}
              />
            </Suspense>
          ) : contentQuery.data ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-medium">{t("settings:skillsManager_skillFile")}</h3>
                <div className="flex items-center gap-1">
                  <Badge variant="outline" size="sm">
                    {formatBytes(contentQuery.data.sizeBytes)}
                  </Badge>
                  <CopyTextButton
                    text={contentQuery.data.contents}
                    label={t("settings:skillsManager_skillFile")}
                    iconOnly
                  />
                </div>
              </div>
              <pre className="max-h-[42vh] overflow-auto rounded-xl border border-border bg-[var(--color-background-elevated-primary-opaque)] p-3 font-mono text-ui-sm leading-relaxed whitespace-pre-wrap">
                {contentQuery.data.contents}
              </pre>
            </div>
          ) : null}
        </SheetPanel>
        {props.entry && (props.canReveal || canDeleteEntry(props.entry)) && (
          <SheetFooter>
            {props.canReveal && canRevealEntry(props.entry) && (
              <Button variant="outline" onClick={props.onReveal}>
                {t("settings:skillsManager_reveal")}
              </Button>
            )}
            {canEditEntry(props.entry) && (
              <Button onClick={props.onEdit}>{t("settings:skillsManager_edit")}</Button>
            )}
            {canDeleteEntry(props.entry) && (
              <Button variant="destructive-outline" onClick={props.onDelete}>
                {t("settings:skillsManager_delete")}
              </Button>
            )}
          </SheetFooter>
        )}
      </SheetPopup>
    </Sheet>
  );
}
