// FILE: ComposerVoiceSetupDialog.tsx
// Purpose: Set up the host's selected model before requesting microphone access.
// Layer: Chat composer presentation

import { findHexModel } from "@synara/hex-stt/modelCatalog";

import { localVoiceDownloadPercent, useLocalVoiceDictation } from "~/hooks/useLocalVoiceDictation";
import { useTranslation } from "~/i18n";
import { isLocalVoiceDownloadActive } from "~/localVoiceStatusStore";
import { UsageProgressTrack } from "../UsageProgressTrack";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { sanitizeVoiceErrorMessage } from "../ChatView.logic";

export function ComposerVoiceSetupDialog({
  onClose,
  onStart,
}: {
  onClose: () => void;
  onStart: (() => void) | null;
}) {
  const { t } = useTranslation();
  const {
    status,
    isLoading,
    startDownload,
    cancelDownload,
    isStartingDownload,
    isCancelling,
    downloadRequestFailed,
    refresh,
  } = useLocalVoiceDictation(true);
  const model = status?.models.find((entry) => entry.id === status.selected.model);
  const info = findHexModel(model?.id);
  const download = status?.download;
  const busy = isLocalVoiceDownloadActive(status);
  const sameModel =
    download !== undefined && download.state !== "idle" && download.model === model?.id;
  const supported =
    status?.available === true &&
    status.engine === "on-device" &&
    model !== undefined &&
    info !== null &&
    (info.id !== "sense_voice_small" || (model.installed && model.verified));
  const installed = model?.installed === true && model.verified;
  const repair = model?.installed && !model.verified;
  const ready = supported && installed && !busy && onStart !== null;
  const failed = sameModel && download.state === "failed";
  const percent = sameModel ? localVoiceDownloadPercent(status) : null;

  const description = (() => {
    if (isLoading) return t("settings:dictationChecking");
    if (!status || status.engine !== "on-device") return t("chat:dictationSetupUnavailable");
    if (!status.available) return t("chat:dictationSetupEngine");
    if (!supported) return t("chat:dictationSetupModel");
    if (busy && !sameModel) return t("chat:dictationSetupBusy");
    if (ready) return model.name;
    if (downloadRequestFailed) return t("chat:dictationSetupError");
    if (failed) {
      return t("settings:dictationDownloadFailed", {
        message: sanitizeVoiceErrorMessage(download.message),
      });
    }
    if (download?.state === "verifying") return t("settings:dictationVerifying");
    if (download?.state === "loading") return t("chat:dictationSetupLoading");
    if (busy || isStartingDownload) {
      return percent === null
        ? t("chat:dictationSetupDownloading")
        : t("settings:dictationDownloading", { percent });
    }
    return t(repair ? "chat:dictationSetupRepairNeeded" : "chat:dictationSetupHost");
  })();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        className="max-w-sm"
        onKeyDown={(event) => {
          if (event.key === "Enter") event.stopPropagation();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pe-7">
            {t(ready ? "chat:dictationSetupReady" : "chat:dictationSetup")}
          </DialogTitle>
          <DialogDescription role="status" className="break-words">
            {description}
          </DialogDescription>
        </DialogHeader>
        {supported && !ready && (!busy || sameModel) ? (
          <DialogPanel className="space-y-2 text-ui-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words font-medium">{model.name}</span>
              <span className="shrink-0 text-muted-foreground">
                {t("chat:dictationSetupSize", {
                  size: Math.round((model.downloadBytes || info.downloadBytes) / 1_000_000),
                })}
              </span>
            </div>
            {!status.verified ? (
              <p className="text-muted-foreground">
                {t("settings:dictationEngineUnverified", { version: status.version ?? "" })}
              </p>
            ) : null}
            {percent !== null ? (
              <UsageProgressTrack
                label={model.name}
                remainingPercent={percent}
                fillClassName="bg-primary motion-reduce:transition-none"
                markerClassName="bg-primary"
              />
            ) : null}
          </DialogPanel>
        ) : null}
        <DialogFooter>
          {ready ? (
            <Button onClick={onStart}>{t("chat:dictationSetupStart")}</Button>
          ) : supported && busy && sameModel ? (
            <Button variant="secondary" disabled={isCancelling} onClick={cancelDownload}>
              {t("settings:dictationDownloadCancel")}
            </Button>
          ) : supported && !busy ? (
            <Button
              disabled={isStartingDownload || installed}
              onClick={() => startDownload(model.id)}
            >
              {t(
                failed || downloadRequestFailed
                  ? "common:common_retry"
                  : repair
                    ? "chat:dictationSetupRepair"
                    : "settings:dictationModelDownload",
              )}
            </Button>
          ) : !isLoading ? (
            <Button variant="secondary" onClick={refresh}>
              {t("common:common_retry")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
