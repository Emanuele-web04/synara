import { Checkbox } from "../ui/checkbox";
import { useKanbanUiStore } from "../../kanbanUiStore";
import { useTranslation } from "~/i18n";

export function NeedsReviewFilter() {
  const { t } = useTranslation();

  const needsReviewEnabled = useKanbanUiStore((state) => state.kanbanNeedsReviewFilter);
  const setNeedsReviewEnabled = useKanbanUiStore((state) => state.setKanbanNeedsReviewFilter);
  return (
    <label className="flex cursor-pointer items-center gap-1.5 text-ui-xs text-muted-foreground">
      <Checkbox
        checked={needsReviewEnabled}
        onCheckedChange={(checked) => setNeedsReviewEnabled(checked === true)}
      />
      {t("common:list_needsReview")}
    </label>
  );
}
