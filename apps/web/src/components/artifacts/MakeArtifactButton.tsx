import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import { useOpenSynaraPlan } from "../settings/BillingSettingsPanel";
import { Button } from "../ui/button";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import { toastManager } from "../ui/toast";
import { openArtifactPane } from "./artifactPane";
import type { ArtifactPage } from "./useArtifactPage";

export function MakeArtifactButton({ page }: { page: ArtifactPage }) {
  const { target, granted, ready, preview } = page;
  const { t } = useTranslation();
  const openPlan = useOpenSynaraPlan();
  const [open, setOpen] = useState(false);
  const convert = useMutation({
    mutationFn: () => ensureNativeApi().orchestration.artifact({ ...target, action: "convert" }),
    onSuccess: () => openArtifactPane(target.threadId, target.artifactId),
    onError: () => toastManager.add({ type: "error", title: t("workspace:artifactConvertFailed") }),
    retry: false,
  });
  const label = t("workspace:artifactConvert");
  if (granted)
    return (
      <Button
        size="xs"
        variant="outline"
        disabled={!preview.data || convert.isPending}
        onClick={() => convert.mutate()}
      >
        {label}
      </Button>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger disabled={!ready} render={<Button size="xs" variant="outline" />}>
        {label}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72 max-w-[90vw]">
        <div className="flex flex-col gap-2">
          <PopoverTitle className="text-ui-sm font-medium">
            {t("workspace:artifactUpgradeTitle")}
          </PopoverTitle>
          <PopoverDescription className="text-ui-sm leading-snug">
            {t("workspace:artifactLocalHint")}
          </PopoverDescription>
          <div className="mt-1 flex justify-end gap-1">
            <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
              {t("workspace:artifactKeepLocal")}
            </Button>
            <Button
              size="xs"
              onClick={() => {
                setOpen(false);
                openPlan();
              }}
            >
              {t("workspace:artifactUpgrade")}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
