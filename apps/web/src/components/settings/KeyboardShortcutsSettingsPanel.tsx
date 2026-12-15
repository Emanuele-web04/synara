// FILE: KeyboardShortcutsSettingsPanel.tsx
// Purpose: Settings → Keybindings: every built-in command with its shortcuts, each one
//          changed, added, or removed in place, plus the reset back to what ships.
// Layer: Settings UI components
// Depends on: the shortcut editor model, the recorder dialog, server keybindings config, and the Kbd pill.

import type {
  ResolvedKeybindingsConfig,
  ServerConfig,
  ServerKeybindingEdit,
} from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { SearchInput } from "~/components/ui/search-input";
import { ShortcutKbd } from "~/components/ui/kbd";
import { toastManager } from "~/components/ui/toast";
import { showConfirmDialogFallback } from "~/confirmDialogFallback";
import {
  buildShortcutEditorRows,
  filterShortcutEditorRows,
  shortcutRemoveEdits,
  type ShortcutEditorBinding,
  type ShortcutEditorRow,
  type ShortcutEditorSource,
} from "~/keybindingEditor";
import { CentralIcon } from "~/lib/central-icons";
import { AddPlusIcon, PencilIcon, ResetIcon, TrashCanIcon } from "~/lib/icons";
import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import { serverConfigQueryOptions, serverQueryKeys } from "~/lib/serverReactQuery";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { cn, getNavigatorPlatform } from "~/lib/utils";
import {
  SETTINGS_CARD_ROW_CLASS_NAME,
  SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME,
  SETTINGS_CARD_ROW_TITLE_CLASS_NAME,
} from "~/settingsPanelStyles";
import { SettingsCard, SettingsEmptyState } from "./SettingsPanelPrimitives";
import { ShortcutRecorderDialog, type ShortcutRecorderTarget } from "./ShortcutRecorderDialog";
import { useTranslation } from "~/i18n";

// Stable empty reference while the server config query is still loading.
const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

/** The live bindings as editor rows, and the one call that changes them. */
function useShortcutEditor() {
  const { t } = useTranslation();

  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const queryClient = useQueryClient();
  const source: ShortcutEditorSource = {
    keybindings: serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS,
    defaultKeybindings: serverConfigQuery.data?.defaultKeybindings,
    platform: getNavigatorPlatform(),
  };

  const applyEdits = async (edits: ServerKeybindingEdit[]): Promise<boolean> => {
    if (edits.length === 0) return true;
    try {
      const result = await ensureNativeApi().server.editKeybindings({ edits });
      // Issues arrive with the config update that follows the write; the edit reply
      // does not carry them.
      queryClient.setQueryData(serverQueryKeys.config(), (current: ServerConfig | undefined) =>
        current ? { ...current, keybindings: result.keybindings } : current,
      );
      return true;
    } catch (error) {
      // The server refuses edits made from bindings that changed in the meantime; load
      // the current ones so the list and an open dialog show what is really there.
      void queryClient.invalidateQueries({ queryKey: serverQueryKeys.config() });
      toastManager.add({
        type: "error",
        title: t("settings:couldNotChangeShortcuts"),
        description: error instanceof Error ? error.message : t("chat:tryAgain"),
      });
      return false;
    }
  };

  return {
    source,
    rows: buildShortcutEditorRows(source),
    isLoading: serverConfigQuery.data === undefined,
    applyEdits,
  };
}

/** Header action for the Keybindings section: puts every built-in shortcut back. */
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
    // `.finally` instead of try/finally: React Compiler skips components that use it.
    await (async () => {
      if (await applyEdits([{ type: "reset" }])) {
        toastManager.add({ type: "success", title: t("settings:shortcutsResetToDefaults") });
      }
    })().finally(() => {
      setIsResetting(false);
    });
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
      <p className="mb-3">App shortcuts are managed on this computer.</p>
      <Button onClick={() => frame.controller.navigate("/settings?section=shortcuts")}>
        Edit keybindings on this computer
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
    // `.finally` instead of try/finally: React Compiler skips components that use it.
    await (async () => {
      await applyEdits(shortcutRemoveEdits(binding));
    })().finally(() => {
      setIsRemoving(false);
    });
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
        // Tighter than a regular settings row: this list runs to dozens of commands. The
        // density setting still scales it.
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
