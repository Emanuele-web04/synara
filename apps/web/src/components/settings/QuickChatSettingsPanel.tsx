import type { DesktopAppSnapSettingsPane, DesktopAppSnapState } from "@synara/contracts";
import { type ReactNode, useState } from "react";

import type { AppSettingsBinding } from "~/appSettings";
import { Button } from "~/components/ui/button";
import { Keycap } from "~/components/ui/keycap";
import { StatusDot } from "~/components/ui/status-chip";
import { Switch } from "~/components/ui/switch";
import { useTranslation } from "~/i18n";
import type { ShortcutEditorBinding, ShortcutEditorRow } from "~/keybindingEditor";
import { splitShortcutLabel } from "~/keybindings";
import { cn } from "~/lib/utils";
import { useMatesStore } from "~/mates/matesStore";
import { matesInOrder } from "~/miniChat/quickChatTargets";
import { appSnapPanePermission, useAppSnapState } from "./AppSnapPermissionSection";
import { QuickChatPreview } from "./QuickChatPreview";
import { QuickChatPrivateAppsRow } from "./QuickChatPrivateAppsRow";
import type { FilmChapterId } from "./quickChatFilm";
import { SettingsCard, SettingsRow } from "./SettingsPanelPrimitives";
import { ShortcutRecorderDialog, type ShortcutRecorderTarget } from "./ShortcutRecorderDialog";
import { useShortcutEditor } from "./useShortcutEditor";

const POINTING_PERMISSIONS: ReadonlyArray<{
  readonly pane: DesktopAppSnapSettingsPane;
  readonly allowed: string;
  readonly missing: string;
}> = [
  {
    pane: "accessibility",
    allowed: "settings:accessibility",
    missing: "settings:quickChatPointingNoAccessibility",
  },
  {
    pane: "screen-recording",
    allowed: "settings:screenRecording",
    missing: "settings:quickChatPointingNoScreenRecording",
  },
];

export function QuickChatSettingsPanel({ settings, updateSettings }: AppSettingsBinding) {
  const { t } = useTranslation();
  const mates = useMatesStore((store) => store.data.mates);
  const [chapter, setChapter] = useState<FilmChapterId | null>(null);
  const [appSnapState, setAppSnapState] = useAppSnapState(true);
  const { source, rows, applyEdits } = useShortcutEditor();
  const [recorderTarget, setRecorderTarget] = useState<ShortcutRecorderTarget | null>(null);
  const [recorderOpen, setRecorderOpen] = useState(false);

  const shortcut = rows.find(({ commands }) => commands.includes("quickChat.toggle"));
  const binding = shortcut?.bindings[0] ?? null;
  const canPoint = appSnapState?.supported === true;
  const pointing = canPoint && settings.quickChatPointing;
  const askForPermissions = () => {
    void window.desktopBridge?.appSnap
      ?.startPermissionSetup(["accessibility", "screenRecording"])
      .then(setAppSnapState)
      .catch(() => undefined);
  };
  return (
    <div className="space-y-4">
      <SettingsCard divided={false}>
        <QuickChatPreview
          keys={binding ? splitShortcutLabel(binding.label) : []}
          mates={matesInOrder(mates)}
          chapter={chapter}
        />
      </SettingsCard>
      <SettingsCard>
        <PreviewedRow chapter="open" onPreview={setChapter}>
          <SettingsRow
            id="setting-quick-chat-shortcut"
            title="settings:quickChatShortcut"
            description="settings:quickChatShortcutDescription"
            control={
              shortcut ? (
                <ShortcutButton
                  row={shortcut}
                  binding={binding}
                  onClick={() => {
                    setRecorderTarget((last) => ({
                      row: shortcut,
                      binding,
                      session: (last?.session ?? 0) + 1,
                    }));
                    setRecorderOpen(true);
                  }}
                />
              ) : null
            }
          />
        </PreviewedRow>
        <PreviewedRow chapter="point" onPreview={setChapter}>
          <SettingsRow
            id="setting-quick-chat-pointing"
            title="settings:quickChatPointing"
            description="settings:quickChatPointingDescription"
            status={
              pointing ? (
                <PointingPermissions state={appSnapState} onAllow={askForPermissions} />
              ) : null
            }
            control={
              <Switch
                checked={pointing}
                disabled={!canPoint}
                onCheckedChange={(checked) => {
                  updateSettings({ quickChatPointing: Boolean(checked) });
                  if (checked) askForPermissions();
                }}
                aria-label={t("settings:quickChatPointing")}
              />
            }
          />
        </PreviewedRow>
        <PreviewedRow chapter="private" onPreview={setChapter}>
          <QuickChatPrivateAppsRow />
        </PreviewedRow>
      </SettingsCard>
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

/** While the pointer or the keyboard is on it, the preview stays on its part. */
function PreviewedRow({
  chapter,
  onPreview,
  children,
}: {
  chapter: FilmChapterId;
  onPreview: (chapter: FilmChapterId | null) => void;
  children: ReactNode;
}) {
  return (
    <div
      className="transition-colors hover:bg-foreground/2"
      // Not on enter: after a dialog closes, the row that lies under a resting pointer is entered too.
      onPointerMove={() => onPreview(chapter)}
      onPointerLeave={() => onPreview(null)}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) onPreview(chapter);
      }}
      onBlur={() => onPreview(null)}
    >
      {children}
    </div>
  );
}

function ShortcutButton({
  row,
  binding,
  onClick,
}: {
  row: ShortcutEditorRow;
  binding: ShortcutEditorBinding | null;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  if (!binding) {
    return (
      <Button variant="outline" size="sm" onClick={onClick}>
        {t("settings:setShortcut")}
      </Button>
    );
  }
  return (
    <button
      type="button"
      title={t("settings:changeShortcut")}
      aria-label={t("settings:changeTheShortcutFor", { value0: binding.label, value1: row.label })}
      className="flex gap-1 rounded-xl p-1 outline-none transition-colors hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClick}
    >
      {splitShortcutLabel(binding.label).map((key) => (
        <Keycap key={key} label={key} size="sm" />
      ))}
    </button>
  );
}

function PointingPermissions({
  state,
  onAllow,
}: {
  state: DesktopAppSnapState;
  onAllow: () => void;
}) {
  const { t } = useTranslation();
  const isAllowed = (pane: DesktopAppSnapSettingsPane) =>
    appSnapPanePermission(state, pane) === "granted";
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {POINTING_PERMISSIONS.map(({ pane, allowed, missing }) => (
        <span key={pane} className="inline-flex items-center gap-1.5">
          <StatusDot
            aria-hidden
            className={cn(isAllowed(pane) ? "bg-emerald-500" : "border border-foreground/40")}
          />
          {t(isAllowed(pane) ? allowed : missing)}
        </span>
      ))}
      {POINTING_PERMISSIONS.every(({ pane }) => isAllowed(pane)) ? null : (
        <Button variant="outline" size="xs" onClick={onAllow}>
          {t("common:allow")}
        </Button>
      )}
    </span>
  );
}
