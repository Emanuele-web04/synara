import { ChangelogAccordion } from "../whatsNew/ChangelogAccordion";
import { WHATS_NEW_ENTRIES } from "../whatsNew/entries";
import { sortEntriesByVersionDesc, type WhatsNewEntry } from "../whatsNew/logic";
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

export interface ReleaseHistoryDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly entries?: readonly WhatsNewEntry[];
  readonly defaultExpandedVersion?: string | null;
}

export default function ReleaseHistoryDialog({
  open,
  onOpenChange,
  entries: entriesProp,
  defaultExpandedVersion: defaultExpandedVersionProp,
}: ReleaseHistoryDialogProps) {
  const { t } = useTranslation();

  const entries = entriesProp ?? WHATS_NEW_ENTRIES;
  const defaultExpandedVersion = defaultExpandedVersionProp ?? null;
  const sorted = sortEntriesByVersionDesc(entries);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg gap-0 p-0">
        <DialogHeader className="gap-1 p-4 pr-12">
          <DialogTitle className="text-base">{t("common:advanced_releaseHistory")}</DialogTitle>
          <DialogDescription className="text-ui leading-snug">
            {t("common:everyCuratedReleaseNewestFirst")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="max-h-[min(62vh,520px)] px-4 py-3">
          <ChangelogAccordion entries={sorted} defaultExpandedVersion={defaultExpandedVersion} />
        </DialogPanel>

        <DialogFooter>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t("common:app_close")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
