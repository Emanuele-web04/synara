import { useEffect, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { SearchInput } from "~/components/ui/search-input";
import { ShortcutKbd } from "~/components/ui/kbd";
import { toastManager } from "~/components/ui/toast";
import { showConfirmDialogFallback } from "~/confirmDialogFallback";
import {
  filterShortcutEditorRows,
  shortcutRemoveEdits,
  type ShortcutEditorBinding,
  type ShortcutEditorRow,
} from "~/keybindingEditor";
import { CentralIcon } from "~/lib/central-icons";
import { AddPlusIcon, PencilIcon, ResetIcon, TrashCanIcon } from "~/lib/icons";
import { readNativeApi } from "~/nativeApi";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { cn } from "~/lib/utils";
import {
  SETTINGS_CARD_ROW_CLASS_NAME,
  SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME,
  SETTINGS_CARD_ROW_TITLE_CLASS_NAME,
} from "~/settingsPanelStyles";
import { SettingsCard, SettingsEmptyState } from "./SettingsPanelPrimitives";
import { ShortcutRecorderDialog, type ShortcutRecorderTarget } from "./ShortcutRecorderDialog";
import { t, useTranslation } from "~/i18n";
import { settleAfter } from "~/lib/settle";
import { useShortcutEditor } from "./useShortcutEditor";

export function KeyboardShortcutsResetButton() {
  return readWorkspaceFrame() ? null : <LocalKeyboardShortcutsResetButton />;
}

function LocalKeyboardShortcutsResetButton() {
  const { t } = useTranslation();

  const { rows, isLoading, applyEdits } = useShortcutEditor();
  const [isResetting, setIsResetting] = useState(false);
  const customized = rows.some((row) => !row.isDefault);

  const resetAll = async () => {
    const message = [
      "Reset all shortcuts to their defaults?",
      "Every shortcut you changed, added, or removed goes back to what Synara ships with. Project script shortcuts are kept.",
    ].join("\n");
    const api = readNativeApi();
    const confirmed = api
      ? await api.dialogs.confirm(message)
      : await showConfirmDialogFallback(message);
    if (!confirmed) return;
    setIsResetting(true);
    await settleAfter(
      async () => {
        if (await applyEdits([{ type: "reset" }])) {
          toastManager.add({ type: "success", title: t("settings:shortcutsResetToDefaults") });
        }
      },
      () => {
        setIsResetting(false);
      },
    );
  };

  return (
    <Button
      size="xs"
      variant="outline"
      className="shrink-0"
      disabled={isLoading || !customized || isResetting}
      onClick={() => void resetAll()}
    >
      <ResetIcon className="size-3.5" />
      {t("settings:resetAllToDefaults")}
    </Button>
  );
}

export function KeyboardShortcutsSettingsPanel() {
  const frame = readWorkspaceFrame();
  useEffect(() => {
    frame?.controller.navigate("/settings?section=shortcuts");
  }, [frame]);
  return frame ? (
    <SettingsEmptyState>
      <p className="mb-3">{t("settings:appShortcutsAreManagedOnThisComputer")}</p>
      <Button onClick={() => frame.controller.navigate("/settings?section=shortcuts")}>
        {t("settings:editKeybindingsOnThisComputer")}
      </Button>
    </SettingsEmptyState>
  ) : (
    <LocalKeyboardShortcutsSettingsPanel />
  );
}

function LocalKeyboardShortcutsSettingsPanel() {
  const { t } = useTranslation();

  const { source, rows, isLoading, applyEdits } = useShortcutEditor();
  const [query, setQuery] = useState("");
  const [recorderTarget, setRecorderTarget] = useState<ShortcutRecorderTarget | null>(null);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const recorderSessionRef = useRef(0);
  const [isRemoving, setIsRemoving] = useState(false);
  const filteredRows = filterShortcutEditorRows(rows, query);

  const record = (row: ShortcutEditorRow, binding: ShortcutEditorBinding | null) => {
    recorderSessionRef.current += 1;
    setRecorderTarget({ row, binding, session: recorderSessionRef.current });
    setRecorderOpen(true);
  };
  const remove = async (binding: ShortcutEditorBinding) => {
    if (isRemoving) return;
    setIsRemoving(true);
    await settleAfter(
      async () => {
        await applyEdits(shortcutRemoveEdits(binding));
      },
      () => {
        setIsRemoving(false);
      },
    );
  };

  return (
    <div className="space-y-3">
      <div className="relative w-full">
        <SearchInput
          type="search"
          nativeInput
          placeholder={t("common:searchShortcuts")}
          value={query}
          aria-label={t("common:searchShortcuts")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
          }}
          className="[&>[data-slot=input]]:pr-9"
        />
        <CentralIcon
          name="cmd-box"
          className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--color-text-foreground-tertiary)]"
        />
      </div>

      {isLoading ? (
        <SettingsEmptyState layout="status">{t("settings:loadingShortcuts")}</SettingsEmptyState>
      ) : filteredRows.length > 0 ? (
        <SettingsCard>
          {filteredRows.map((row) => (
            <ShortcutRow
              key={row.id}
              row={row}
              disabled={isRemoving}
              onRecord={(binding) => record(row, binding)}
              onRemove={(binding) => void remove(binding)}
            />
          ))}
        </SettingsCard>
      ) : (
        <SettingsEmptyState>{t("settings:noShortcutsMatchQuery", { query })}</SettingsEmptyState>
      )}

      <ShortcutRecorderDialog
        open={recorderOpen}
        target={recorderTarget}
        source={source}
        onOpenChange={setRecorderOpen}
        onApply={applyEdits}
      />
    </div>
  );
}

function ShortcutRow({
  row,
  disabled,
  onRecord,
  onRemove,
}: {
  row: ShortcutEditorRow;
  disabled: boolean;
  onRecord: (binding: ShortcutEditorBinding | null) => void;
  onRemove: (binding: ShortcutEditorBinding) => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={cn(
        SETTINGS_CARD_ROW_CLASS_NAME,
        "group/shortcut flex flex-wrap items-center gap-x-3 gap-y-1.5 py-[calc(var(--app-density-settings-row-padding-y,0.625rem)*0.6)]",
      )}
    >
      <div className="min-w-0 flex-1 basis-48">
        <div
          className={cn(
            SETTINGS_CARD_ROW_TITLE_CLASS_NAME,
            "inline-flex items-center gap-2 leading-snug",
          )}
        >
          {row.label}
          {/* Quick chat ships in Stable while still in beta. */}
          {row.commands.includes("quickChat.toggle") ? (
            <Badge variant="secondary" size="sm">
              {t("workspace:beta")}
            </Badge>
          ) : null}
        </div>
        <div className={cn(SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME, "text-ui-sm leading-snug")}>
          {row.description}
        </div>
      </div>
      <div className="flex min-w-0 max-w-full flex-col gap-0.5">
        {row.bindings.length > 0 ? (
          row.bindings.map((binding, index) => (
            <div key={binding.id} className="flex min-h-6 flex-wrap items-center gap-0.5">
              <ShortcutKbd shortcutLabel={binding.label} groupClassName="mr-1.5 shrink-0" />
              <IconButton
                label={t("settings:changeTheShortcutFor", {
                  value0: binding.label,
                  value1: row.label,
                })}
                tooltip={t("settings:changeShortcut")}
                disabled={disabled}
                onClick={() => onRecord(binding)}
              >
                <PencilIcon className="size-3" />
              </IconButton>
              {index === row.bindings.length - 1 ? (
                <IconButton
                  label={t("settings:addAnotherShortcutFor", { value0: row.label })}
                  tooltip={t("settings:addAnotherShortcut")}
                  className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover/shortcut:opacity-100 pointer-coarse:opacity-100"
                  disabled={disabled}
                  onClick={() => onRecord(null)}
                >
                  <AddPlusIcon className="size-3" />
                </IconButton>
              ) : null}
              <IconButton
                label={t("settings:removeTheShortcutFrom", {
                  value0: binding.label,
                  value1: row.label,
                })}
                tooltip={t("settings:removeShortcut")}
                className="ml-auto"
                disabled={disabled}
                onClick={() => onRemove(binding)}
              >
                <TrashCanIcon />
              </IconButton>
            </div>
          ))
        ) : (
          <div className="flex min-h-6 flex-wrap items-center gap-0.5">
            <span className="mr-1.5 text-ui text-muted-foreground">{t("git:unassigned")}</span>
            <IconButton
              label={t("settings:setAShortcutFor", { value0: row.label })}
              tooltip={t("settings:setShortcut")}
              disabled={disabled}
              onClick={() => onRecord(null)}
            >
              <PencilIcon className="size-3" />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
}
