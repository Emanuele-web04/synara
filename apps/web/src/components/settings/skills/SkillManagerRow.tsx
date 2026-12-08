// FILE: SkillManagerRow.tsx
// Purpose: One grouped skill row in Settings -> Skills.
// Layer: Settings UI components

import {
  formatSkillOriginLabel,
  type SkillManagerEntry,
  type SkillVisibility,
} from "../skillsSettingsModel";
import { Badge } from "~/components/ui/badge";
import { CopyTextButton } from "~/components/ui/copyTextButton";
import { IconButton } from "~/components/ui/icon-button";
import { Menu, MenuItem, MenuPopupBase, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { ProviderIcon } from "~/components/ProviderIcon";
import { EllipsisIcon, SkillCubeIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { SettingsListRow } from "../SettingsPanelPrimitives";

function ProviderStack({ entry }: { entry: SkillManagerEntry }) {
  if (entry.providers.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {entry.providers.map((provider) => (
        <span
          key={provider}
          className="inline-flex size-4 items-center justify-center rounded-full border border-background bg-background"
        >
          <ProviderIcon provider={provider} className="size-3" />
        </span>
      ))}
    </span>
  );
}

export function SkillManagerRow(props: {
  readonly entry: SkillManagerEntry;
  readonly visibility: SkillVisibility;
  readonly pending: boolean;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canReveal: boolean;
  readonly canCopy: boolean;
  readonly onToggle: (checked: boolean) => void;
  readonly onDetails: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onReveal: () => void;
  readonly onCopy: () => void;
}) {
  const { t } = useTranslation();
  const { entry } = props;
  const path = entry.primaryCopy?.directory ?? entry.primaryCopy?.path ?? "";
  const hidden = !props.visibility.checked;
  const statusLabel = hidden
    ? t("settings:skillsManager_hidden")
    : entry.status === "active"
      ? t("settings:skillsManager_active")
      : t("settings:skillsManager_shadowed");
  const statusVariant = hidden ? "outline" : entry.status === "active" ? "success" : "outline";

  return (
    <SettingsListRow
      align="start"
      leading={<SkillCubeIcon className="size-4" aria-hidden="true" />}
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="min-w-0 max-w-full truncate text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={props.onDetails}
          >
            {entry.displayName}
          </button>
          <Badge variant={statusVariant} size="sm">
            {statusLabel}
          </Badge>
          {entry.issues.length > 0 ? (
            <Badge variant="warning" size="sm">
              {t("settings:skillsManager_issueCount", { count: entry.issues.length })}
            </Badge>
          ) : null}
        </span>
      }
      description={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="line-clamp-2 text-ui text-muted-foreground">{entry.description}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            <ProviderStack entry={entry} />
            <span className="truncate text-ui-sm text-muted-foreground">
              {entry.origins.map(formatSkillOriginLabel).join(" · ")}
            </span>
            {entry.copies.length > 1 ? (
              <Badge variant="outline" size="sm">
                {t("settings:skillsManager_copies", { count: entry.copies.length })}
              </Badge>
            ) : null}
          </span>
          {path ? (
            <span className="flex min-w-0 items-center gap-1">
              <code className="min-w-0 truncate text-ui-sm text-muted-foreground" title={path}>
                {path}
              </code>
              <CopyTextButton text={path} label={t("settings:skillsManager_folderPath")} iconOnly />
            </span>
          ) : null}
        </span>
      }
      actions={
        <>
          <Switch
            checked={props.visibility.checked}
            disabled={props.visibility.disabled || props.pending}
            onCheckedChange={(checked) => props.onToggle(Boolean(checked))}
            aria-label={t("settings:skillsManager_showInPicker", { name: entry.displayName })}
          />
          <Menu>
            <MenuTrigger
              render={
                <IconButton label={t("settings:skillsManager_actions")} disabled={props.pending}>
                  <EllipsisIcon />
                </IconButton>
              }
            />
            <MenuPopupBase align="end">
              <MenuItem onClick={props.onDetails}>{t("settings:skillsManager_details")}</MenuItem>
              <MenuItem
                onClick={props.onReveal}
                disabled={!props.canReveal}
                className={cn(!props.canReveal && "opacity-50")}
              >
                {t("settings:skillsManager_reveal")}
              </MenuItem>
              <MenuItem onClick={props.onEdit} disabled={!props.canEdit}>
                {t("settings:skillsManager_edit")}
              </MenuItem>
              <MenuItem onClick={props.onCopy} disabled={!props.canCopy}>
                {t("settings:skillsManager_copyToPortable")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                onClick={props.onDelete}
                disabled={!props.canDelete}
                className="text-destructive data-highlighted:text-destructive"
              >
                {t("settings:skillsManager_delete")}
              </MenuItem>
            </MenuPopupBase>
          </Menu>
        </>
      }
    />
  );
}
