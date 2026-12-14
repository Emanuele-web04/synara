// FILE: MatesSettingsPanel.tsx
// Purpose: Settings → Mates (Beta) on Synara's own settings primitives (SettingsSection,
//          SettingsRow, SettingsListRow, ui/switch, the settings select and segmented control):
//          the mates (face, name and role, where each works and its engine; Edit opens its sheet;
//          New mate…), then how mates work: how they recap, whether they control chats without
//          asking, the merge proof and how many tasks run at once. Values come from the live
//          SynMate store; each change is one `mates.updateSettings` call (the server owns the
//          values), and only the control being saved waits for it. On a Mac, Point and ask's
//          switch follows (a local desktop preference). Without Alto it shows the Mates page's
//          gate.
// Layer: Settings UI panel
// Exports: MatesSettingsPanel

import {
  MATE_PARALLEL_TASKS_MAX,
  MATE_PARALLEL_TASKS_MIN,
  type Mate,
  type MateRecapMode,
  type MatesUpdateSettingsInput,
} from "@synara/contracts";
import { useEffect, useState } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { PointAskSettingsSection } from "~/pointAsk/PointAskSettingsRow";
import { SETTINGS_TARGETS } from "~/settingsNavigation";
import { useStore } from "~/store";
import { orderedMates } from "~/mates/matesState.logic";
import {
  restartMatesLiveSync,
  retryMatesLoad,
  startMatesLiveSync,
  useMatesStore,
} from "~/mates/matesStore";

import { toastMatesError } from "../matesErrors";
import { SettingsSegmentedControl, SettingsSelectControl } from "../../settings/SettingControls";
import {
  SettingsCard,
  SettingsEmptyState,
  SettingsListRow,
  SettingsRow,
  SettingsSection,
  SettingsSectionShell,
} from "../../settings/SettingsPanelPrimitives";
import { Button } from "../../ui/button";
import { SelectItem } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { MateFace, mateMood } from "../MateFace";
import { MateSheetHost } from "../editor/MateSheet";
import { useMateEditor } from "../editor/mateEditorStore";
import { MatesAltoGate } from "../shell/MatesAltoGate";
import { engineLabel } from "../thread/useEngineMenu";

type SettingKey = keyof MatesUpdateSettingsInput;

const PARALLEL_TASK_COUNTS = Array.from(
  { length: MATE_PARALLEL_TASKS_MAX - MATE_PARALLEL_TASKS_MIN + 1 },
  (_, index) => String(index + MATE_PARALLEL_TASKS_MIN),
);

const RECAP_OPTIONS = [
  { value: "request", label: "matesEditor:recapRequest" },
  { value: "task", label: "matesEditor:recapTask" },
] as const satisfies readonly { value: MateRecapMode; label: string }[];

function MatesSection() {
  const { t } = useTranslation();
  const mates = useMatesStore((store) => store.data.mates);
  const projects = useStore((store) => store.projects);
  const openEdit = useMateEditor((store) => store.openEdit);
  const openCreate = useMateEditor((store) => store.openCreate);
  const { main, pinned, others } = orderedMates(mates);
  const ordered = [...(main ? [main] : []), ...pinned, ...others];
  const where = (mate: Mate) =>
    mate.scope.projects === "all"
      ? t("matesEditor:allProjects")
      : mate.scope.projects
          .map(
            (id) =>
              projects.find((project) => project.id === id)?.name ??
              t("matesEditor:removedProject"),
          )
          .join(", ");
  return (
    <SettingsSectionShell
      title="matesEditor:settingsMatesSection"
      action={
        <Button size="xs" variant="ghost" onClick={() => openCreate()}>
          {t("matesEditor:newMateEllipsis")}
        </Button>
      }
    >
      <SettingsCard>
        {ordered.map((mate) => (
          <SettingsListRow
            key={mate.id}
            leading={<MateFace mate={mate} size="row" mood={mateMood(mate.status)} />}
            title={mate.role ? `${mate.name} · ${mate.role}` : mate.name}
            description={
              <span className="block truncate">{`${where(mate)} · ${engineLabel(mate.modelSelection)}`}</span>
            }
            actions={
              <Button
                size="sm"
                variant="outline"
                aria-label={t("mates:editMate", { name: mate.name })}
                onClick={() => openEdit(mate.id)}
              >
                {t("matesEditor:edit")}
              </Button>
            }
          />
        ))}
      </SettingsCard>
      <p className="px-2 text-ui-sm text-muted-foreground">{t("matesEditor:settingsMatesHint")}</p>
    </SettingsSectionShell>
  );
}

export function MatesSettingsPanel() {
  const { t } = useTranslation();
  const status = useMatesStore((store) => store.status);
  const settings = useMatesStore((store) => store.data.settings);
  // The settings being saved: each control waits for its own answer, the rest stay usable.
  const [pending, setPending] = useState<ReadonlySet<SettingKey>>(() => new Set());

  useEffect(() => {
    const current = useMatesStore.getState().status;
    if (current === "subscription_required" || current === "sign_in_required")
      restartMatesLiveSync();
    else if (current === "idle") startMatesLiveSync();
  }, []);

  if (status === "subscription_required" || status === "sign_in_required") {
    return (
      <SettingsCard>
        <div className="px-4 py-8">
          <MatesAltoGate needsSignIn={status === "sign_in_required"} />
        </div>
      </SettingsCard>
    );
  }
  if (status === "unavailable") {
    return <SettingsEmptyState>{t("matesEditor:unavailable")}</SettingsEmptyState>;
  }
  if (status === "error") {
    return (
      <SettingsEmptyState tone="destructive">
        <div className="flex flex-col items-center gap-3">
          <span>{t("matesEditor:settingsLoadFailed")}</span>
          <Button size="sm" variant="outline" onClick={retryMatesLoad}>
            {t("common:common_retry")}
          </Button>
        </div>
      </SettingsEmptyState>
    );
  }
  if (status !== "ready") {
    return <SettingsEmptyState layout="status">{t("matesEditor:loading")}</SettingsEmptyState>;
  }

  const save = async (patch: MatesUpdateSettingsInput) => {
    const api = readNativeApi();
    const keys = Object.keys(patch) as SettingKey[];
    if (!api || keys.some((key) => pending.has(key))) return;
    setPending((current) => new Set([...current, ...keys]));
    try {
      const next = await api.mates.updateSettings(patch);
      useMatesStore.getState().applyEvent({ type: "settings-updated", settings: next });
    } catch (error) {
      toastMatesError(t("matesEditor:settingsSaveFailed"), error);
    } finally {
      setPending((current) => new Set([...current].filter((key) => !keys.includes(key))));
    }
  };

  return (
    <div>
      <MatesSection />
      <SettingsSection title="matesEditor:workSection">
        <SettingsRow
          id={SETTINGS_TARGETS.matesRecap}
          title="matesEditor:recap"
          description="matesEditor:recapDescription"
          control={
            <SettingsSegmentedControl<MateRecapMode>
              value={settings.recapMode}
              options={RECAP_OPTIONS}
              ariaLabel={t("matesEditor:recap")}
              disabled={pending.has("recapMode")}
              onValueChange={(recapMode) => {
                if (recapMode !== settings.recapMode) void save({ recapMode });
              }}
            />
          }
        />
        <SettingsRow
          id={SETTINGS_TARGETS.matesControlChats}
          title="matesEditor:controlChats"
          description="matesEditor:controlChatsDescription"
          control={
            <Switch
              checked={settings.controlWithoutAsking}
              disabled={pending.has("controlWithoutAsking")}
              aria-label={t("matesEditor:controlChats")}
              onCheckedChange={(checked) => void save({ controlWithoutAsking: checked })}
            />
          }
        />
        <SettingsRow
          id={SETTINGS_TARGETS.matesMergeProof}
          title="matesEditor:mergeProof"
          description="matesEditor:mergeProofDescription"
          control={
            <Switch
              checked={settings.mergeProofEnabled}
              disabled={pending.has("mergeProofEnabled")}
              aria-label={t("matesEditor:mergeProof")}
              onCheckedChange={(checked) => void save({ mergeProofEnabled: checked })}
            />
          }
        />
        <SettingsRow
          id={SETTINGS_TARGETS.matesParallelTasks}
          title="matesEditor:parallelTasks"
          description="matesEditor:parallelTasksDescription"
          control={
            <SettingsSelectControl
              value={String(settings.maxParallelTasks)}
              disabled={pending.has("maxParallelTasks")}
              ariaLabel={t("matesEditor:parallelTasks")}
              triggerClassName="w-full sm:w-24"
              valueContent={String(settings.maxParallelTasks)}
              onValueChange={(value) => void save({ maxParallelTasks: Number(value) })}
            >
              {PARALLEL_TASK_COUNTS.map((count) => (
                <SelectItem key={count} hideIndicator value={count}>
                  {count}
                </SelectItem>
              ))}
            </SettingsSelectControl>
          }
        />
      </SettingsSection>
      <PointAskSettingsSection />
      <MateSheetHost />
    </div>
  );
}
