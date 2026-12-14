import { useState } from "react";
import { useTranslation } from "~/i18n";
import { GlobeIcon, LinkIcon, LockIcon } from "~/lib/icons";
import { AnnouncementBackdrop } from "../AnnouncementBackdrop";
import { FeatureAnnouncementPopup } from "../AnnouncementSheet";
import { useOpenSynaraPlan } from "../settings/BillingSettingsPanel";
import { Button } from "../ui/button";
import { Dialog, DialogTrigger } from "../ui/dialog";

export function ArtifactUpgradeDialog({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const openPlan = useOpenSynaraPlan();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger disabled={disabled} render={<Button size="xs" variant="outline" />}>
        <LockIcon className="size-3.5" />
        {t("workspace:artifactMakePublic")}
      </DialogTrigger>
      <FeatureAnnouncementPopup
        hero={<ArtifactWebsiteHero />}
        title={t("workspace:artifactUpgradeTitle")}
        description={t("workspace:artifactUpgradeDescription")}
        dismissLabel={t("workspace:artifactKeepLocal")}
        confirmLabel={t("workspace:artifactUpgrade")}
        onDismiss={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          openPlan();
        }}
      />
    </Dialog>
  );
}

const reportBlue = {
  light: "#a5b4fa",
  accent: "#405ae7",
  deep: "#2133a3",
  waveStart: "#809bff",
  waveEnd: "#3049cd",
  glow: "#dfe5ff",
  highlight: "#f0f3ff",
  shadow: "#203bbf",
};

// A decorative website and link. Keep user documents and scripts out of the billing UI.
function ArtifactWebsiteHero() {
  return (
    <div
      data-testid="artifact-website-hero"
      className="absolute inset-0 flex select-none items-center justify-center"
    >
      <AnnouncementBackdrop colors={reportBlue} />
      <div className="relative -translate-y-2 w-[288px] max-w-[80%] drop-shadow-[0_18px_22px_rgba(16,31,116,0.35)]">
        <div className="overflow-hidden rounded-2xl bg-background">
          <div className="flex h-8 items-center gap-1 border-b border-border/60 px-3">
            <span className="size-1.5 rounded-full bg-foreground/25" />
            <span className="size-1.5 rounded-full bg-foreground/15" />
            <span className="size-1.5 rounded-full bg-foreground/10" />
            <span className="ms-5 h-3 w-1/2 rounded bg-muted" />
          </div>
          <div className="flex h-32 items-center gap-5 px-5 pb-3">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="h-2 w-3/4 rounded-full bg-foreground/75" />
              <span className="h-1 w-full rounded-full bg-foreground/15" />
              <div className="mt-1 flex flex-col gap-1.5">
                {[100, 74, 51, 32].map((width, index) => (
                  <div className="h-1.5 rounded-full bg-muted" key={width}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: width + "%",
                        backgroundColor: reportBlue.accent,
                        opacity: 1 - index * 0.18,
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
            <svg viewBox="0 0 80 80" className="size-20 max-w-[39%]" fill="none" strokeWidth="10">
              <circle cx="40" cy="40" r="32" className="stroke-muted" />
              <circle
                cx="40"
                cy="40"
                r="32"
                strokeDasharray="133 202"
                transform="rotate(-90 40 40)"
                stroke={reportBlue.accent}
              />
              <circle
                cx="40"
                cy="40"
                r="32"
                strokeDasharray="38 202"
                transform="rotate(154 40 40)"
                stroke={reportBlue.light}
              />
            </svg>
          </div>
        </div>
        <div className="absolute start-1/2 -bottom-5 flex h-11 w-max max-w-[105%] -translate-x-1/2 items-center gap-2 rounded-full bg-background px-3.5 text-ui font-medium shadow-lg ring-1 ring-foreground/10 rtl:translate-x-1/2">
          <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
          <span dir="ltr" className="truncate">
            artifacts.trysynara.com
          </span>
          <LinkIcon className="size-4 shrink-0" style={{ color: reportBlue.accent }} />
        </div>
      </div>
    </div>
  );
}
