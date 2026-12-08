// FILE: SkillDetailSheet.tsx
// Purpose: Read-only detail view for a grouped skill, including every on-disk copy.
// Layer: Settings UI components

import { useQuery } from "@tanstack/react-query";

import type { SkillInventoryResult } from "@synara/contracts";

import { ensureNativeApi } from "~/nativeApi";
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
import { relativeSkillPath } from "./skillEditor";
import {
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  formatSkillOriginLabel,
  type SkillManagerEntry,
} from "../skillsSettingsModel";
import { useTranslation } from "~/i18n";

function CopyRow(props: {
  readonly inventory: SkillInventoryResult;
  readonly copy: SkillManagerEntry["copies"][number];
}) {
  const { t } = useTranslation();
  const root = props.inventory.roots.find((candidate) => {
    const directory = props.copy.directory;
    const rootPath = candidate.path.replace(/[\\/]+$/u, "");
    return (
      directory === rootPath ||
      directory.startsWith(`${rootPath}/`) ||
      directory.startsWith(`${rootPath}\\`)
    );
  });
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-foreground">
          {formatSkillOriginLabel(props.copy.origin)}
        </span>
        <Badge variant={props.copy.active ? "success" : "outline"} size="sm">
          {props.copy.active
            ? t("settings:skillsManager_active")
            : t("settings:skillsManager_shadowed")}
        </Badge>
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
      </div>
      <p className="mt-1 break-all font-mono text-ui-sm text-muted-foreground">{props.copy.path}</p>
      {root ? (
        <p className="mt-1 text-ui-sm text-muted-foreground">
          {relativeSkillPath(root.path, props.copy.directory)}
        </p>
      ) : null}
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
  readonly inventory: SkillInventoryResult | undefined;
  readonly cwd: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onReveal: () => void;
}) {
  const { t } = useTranslation();
  const path = props.entry?.primaryCopy?.path ?? null;
  const contentQuery = useQuery({
    queryKey: ["skills", "read", path],
    queryFn: async () => {
      if (!path) return null;
      return ensureNativeApi().skills.read({
        path,
        ...(props.cwd ? { cwd: props.cwd } : {}),
      });
    },
    enabled: props.open && path !== null,
    staleTime: 0,
  });

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" variant="inset" className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {props.entry?.displayName ?? t("settings:skillsManager_detailTitle")}
          </SheetTitle>
          <SheetDescription>{props.entry?.description}</SheetDescription>
        </SheetHeader>
        <SheetPanel className="space-y-4">
          {contentQuery.isLoading ? (
            <Skeleton className="h-40 w-full rounded-xl" />
          ) : contentQuery.isError ? (
            <p className="text-ui-sm text-destructive">
              {t("settings:skillsManager_detailLoadFailed")}
            </p>
          ) : contentQuery.data ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-ui font-medium">{t("settings:skillsManager_skillFile")}</h3>
                <div className="flex items-center gap-1">
                  <Badge variant="outline" size="sm">
                    {contentQuery.data.sizeBytes.toLocaleString()} B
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

          {props.entry && props.inventory ? (
            <div className="space-y-2">
              <h3 className="text-ui font-medium">{t("settings:skillsManager_copiesTitle")}</h3>
              {props.entry.copies.map((copy) => (
                <CopyRow key={copy.id} inventory={props.inventory!} copy={copy} />
              ))}
            </div>
          ) : null}
        </SheetPanel>
        <SheetFooter>
          <Button
            variant="outline"
            onClick={props.onReveal}
            disabled={!props.entry || !canRevealEntry(props.entry)}
          >
            {t("settings:skillsManager_reveal")}
          </Button>
          <Button
            variant="outline"
            onClick={props.onEdit}
            disabled={!props.entry || !canEditEntry(props.entry)}
          >
            {t("settings:skillsManager_edit")}
          </Button>
          <Button
            variant="destructive"
            onClick={props.onDelete}
            disabled={!props.entry || !canDeleteEntry(props.entry)}
          >
            {t("settings:skillsManager_delete")}
          </Button>
        </SheetFooter>
      </SheetPopup>
    </Sheet>
  );
}
