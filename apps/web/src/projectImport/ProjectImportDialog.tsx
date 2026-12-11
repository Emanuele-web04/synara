import type { ProjectImportSourceSummary } from "@synara/contracts";
import { useState } from "react";

import { buildProviderInstanceSettingsPatch, useAppSettings } from "~/appSettings";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { ProjectImportPanel } from "./ProjectImportPanel";
import { useProjectImportDialogStore } from "./projectImportDialogStore";
import { useTranslation } from "~/i18n";

export function ProjectImportDialog() {
  const { t } = useTranslation();
  const { settings, updateSettingsAndWait } = useAppSettings();

  const open = useProjectImportDialogStore((store) => store.isOpen);
  const close = useProjectImportDialogStore((store) => store.closeDialog);
  const initialProviders = useProjectImportDialogStore((store) => store.initialProviders);
  const [busy, setBusy] = useState(false);
  const enableSource = async (source: ProjectImportSourceSummary) => {
    const patch = buildProviderInstanceSettingsPatch(settings, source.providerInstanceId, {
      enabled: true,
    });
    if (patch) await updateSettingsAndWait(patch);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogPopup
        showCloseButton
        className="h-[min(660px,85dvh)] max-w-[1040px] overflow-hidden max-sm:h-[85dvh]"
      >
        {open ? (
          <ProjectImportPanel
            onBusyChange={setBusy}
            onClose={() => {
              if (!busy) close();
            }}
            onEnableSource={enableSource}
            header={(summary) => (
              <>
                <DialogTitle className="shrink-0">{t("workspace:importProjects")}</DialogTitle>
                <DialogDescription className="min-w-0 truncate text-ui">
                  {summary ?? t("workspace:continueYourCodexAndClaudeCodeProjectsInSynara")}
                </DialogDescription>
              </>
            )}
            {...(initialProviders ? { initialProviders } : {})}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
