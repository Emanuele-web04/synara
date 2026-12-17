import { useState } from "react";

import { ArrowLeftIcon, ArrowRightIcon } from "~/lib/icons";
import { SynaraLogo } from "@synara/profile-ui/logo";

import { ChangelogAccordion } from "../whatsNew/ChangelogAccordion";
import { FeatureSection } from "../whatsNew/FeatureSection";
import type { WhatsNewEntry } from "../whatsNew/logic";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { useTranslation } from "~/i18n";

type View = "current" | "changelog";

export interface WhatsNewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly currentEntry: WhatsNewEntry | null;
  readonly allEntries: readonly WhatsNewEntry[];
  readonly currentVersion: string;
}

export default function WhatsNewDialog({
  open,
  onOpenChange,
  currentEntry,
  allEntries,
  currentVersion,
}: WhatsNewDialogProps) {
  // Guards a race where the hook has reset but base-ui is still transitioning, which would flash an empty card.
  if (!currentEntry) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogPopup className="max-w-md" />
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg gap-0 p-0" showCloseButton={false}>
        {/* View state lives below DialogPopup, which unmounts children on close, so every open boots into the primary view without a reset effect. */}
        <WhatsNewDialogContent
          currentEntry={currentEntry}
          allEntries={allEntries}
          currentVersion={currentVersion}
          onOpenChange={onOpenChange}
        />
      </DialogPopup>
    </Dialog>
  );
}

function WhatsNewDialogContent({
  currentEntry,
  allEntries,
  currentVersion,
  onOpenChange,
}: {
  readonly currentEntry: WhatsNewEntry;
  readonly allEntries: readonly WhatsNewEntry[];
  readonly currentVersion: string;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();

  const [view, setView] = useState<View>("current");

  return (
    <>
      <DialogHeader className="gap-1 p-4 pr-12">
        {view === "current" ? (
          <CurrentHeader entry={currentEntry} currentVersion={currentVersion} />
        ) : (
          <ChangelogHeader onBack={() => setView("current")} />
        )}
      </DialogHeader>

      <DialogPanel className="max-h-[min(62vh,520px)] px-4 py-3">
        {view === "current" ? (
          <div className="flex flex-col gap-8 py-1">
            {currentEntry.features.map((feature) => (
              <FeatureSection key={feature.id} feature={feature} />
            ))}
          </div>
        ) : (
          <ChangelogAccordion entries={allEntries} defaultExpandedVersion={currentEntry.version} />
        )}
      </DialogPanel>

      {view === "current" && (
        <DialogFooter className="sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground"
            onClick={() => setView("changelog")}
          >
            {t("common:viewChangelog")}
            <ArrowRightIcon className="size-3" />
          </Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t("common:whatsNew_gotIt")}
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

function CurrentHeader({
  entry,
  currentVersion,
}: {
  readonly entry: WhatsNewEntry;
  readonly currentVersion: string;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-3">
      <SynaraLogo aria-hidden className="size-8 shrink-0 text-foreground" />
      <div className="flex min-w-0 flex-col">
        <DialogTitle className="text-base">{t("common:whatSNew")}</DialogTitle>
        <DialogDescription className="text-ui leading-snug">
          {t("common:v")}
          {currentVersion}
          <span aria-hidden="true"> · </span>
          {entry.date}
        </DialogDescription>
      </div>
    </div>
  );
}

function ChangelogHeader({ onBack }: { readonly onBack: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-3">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("common:backToWhatSNew")}
        onClick={onBack}
      >
        <ArrowLeftIcon className="size-4" />
      </Button>
      <div className="flex min-w-0 flex-col">
        <DialogTitle className="text-base">{t("common:whatsNew_completeChangelog")}</DialogTitle>
        <DialogDescription className="text-ui leading-snug">
          {t("common:everyCuratedReleaseNewestFirst")}
        </DialogDescription>
      </div>
    </div>
  );
}
