// FILE: SkillManagerRow.tsx
// Purpose: One grouped skill row in Settings -> Skills.
// Layer: Settings UI components

import type { SkillManagerEntry, SkillVisibility } from "../skillsSettingsModel";
import { Checkbox } from "~/components/ui/checkbox";
import { Badge } from "~/components/ui/badge";
import { IconButton } from "~/components/ui/icon-button";
import { Menu, MenuItem, MenuPopupBase, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { ProviderIcon } from "~/components/ProviderIcon";
import { EllipsisIcon, SkillCubeIcon } from "~/lib/icons";
import { useTranslation } from "~/i18n";
import { SettingsListRow } from "../SettingsPanelPrimitives";

export function SkillManagerRow(props: {
  readonly entry: SkillManagerEntry;
  readonly selected: boolean | null;
  readonly onSelect: (selected: boolean) => void;
  readonly showSource: boolean;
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

  const hidden = !props.visibility.checked;
  const statusLabel =
    props.visibility.reason === "global"
      ? t("settings:skillsManager_hiddenGlobal")
      : hidden
        ? t("settings:skillsManager_hidden")
        : t("settings:skillsManager_shadowed");
  return (
    <SettingsListRow
      leading={
        props.selected !== null ? (
          <Checkbox
            aria-label={t("settings:skillsManager_selectName", { name: entry.displayName })}
            checked={props.selected}
            disabled={props.pending || props.visibility.disabled}
            onCheckedChange={(checked) => props.onSelect(Boolean(checked))}
          />
        ) : entry.primaryCopy?.provider ? (
          <ProviderIcon provider={entry.primaryCopy.provider} className="size-4" />
        ) : (
          <SkillCubeIcon className="size-4" aria-hidden="true" />
        )
      }
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="min-w-0 max-w-full truncate text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={props.onDetails}
          >
            {entry.displayName}
          </button>
          {hidden || entry.status !== "active" ? (
            <Badge variant="outline" size="sm">
              {statusLabel}
            </Badge>
          ) : null}
          {props.showSource && (
            <span className="truncate text-ui-sm font-normal text-muted-foreground">
              {entry.primaryCopy?.originLabel}
            </span>
          )}
          {entry.copies.length > 1 ? (
            <button
              type="button"
              onClick={props.onDetails}
              className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-ui-sm font-medium text-foreground hover:underline"
              aria-label={t("settings:skillsManager_inspect", { name: entry.displayName })}
            >
              {t("settings:skillsManager_copies", { count: entry.copies.length })}
            </button>
          ) : null}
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
        </span>
      }
      actions={
        props.selected === null ? (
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
                  <IconButton
                    label={t("settings:skillsManager_actions", { name: entry.displayName })}
                    disabled={props.pending}
                  >
                    <EllipsisIcon />
                  </IconButton>
                }
              />
              <MenuPopupBase align="end">
                <MenuItem onClick={props.onDetails}>{t("settings:skillsManager_details")}</MenuItem>
                {props.canReveal && (
                  <MenuItem onClick={props.onReveal}>{t("settings:skillsManager_reveal")}</MenuItem>
                )}
                {props.canEdit && (
                  <MenuItem onClick={props.onEdit}>{t("settings:skillsManager_edit")}</MenuItem>
                )}
                {props.canCopy && (
                  <MenuItem onClick={props.onCopy}>
                    {t("settings:skillsManager_copyToPortable")}
                  </MenuItem>
                )}
                {props.canDelete && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      onClick={props.onDelete}
                      className="text-destructive data-highlighted:text-destructive"
                    >
                      {t("settings:skillsManager_delete")}
                    </MenuItem>
                  </>
                )}
              </MenuPopupBase>
            </Menu>
          </>
        ) : null
      }
    />
  );
}
