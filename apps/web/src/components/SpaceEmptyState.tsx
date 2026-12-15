import { SIDEBAR_EMPTY_STATE_CLASS_NAME } from "~/sidebarRowStyles";
import type { Space } from "~/types";
import { Button } from "./ui/button";
import { useTranslation } from "~/i18n";

export function SpaceEmptyState(props: {
  space: Space | null;
  hasProjectsElsewhere: boolean;
  onMoveProjects: () => void;
}) {
  const { t } = useTranslation();

  // Before the first project exists every Space is empty for the same reason, so naming one would misframe a global nothing.
  if (!props.hasProjectsElsewhere) {
    return <p className={SIDEBAR_EMPTY_STATE_CLASS_NAME}>{t("common:emptyStates_noProjects")}</p>;
  }

  const title = props.space
    ? t("common:isEmpty", { value0: props.space.name })
    : t("common:voidIsEmpty");

  return (
    <div className="px-2 pt-4 pb-1 text-center">
      <p className="text-ui text-muted-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-52 text-ui-xs leading-4 text-[var(--color-text-foreground-tertiary)]">
        {props.space
          ? t("common:moveProjectsHereOrRightClickAProjectTo")
          : t("common:newAndUnassignedProjectsAppearHere")}
      </p>
      {props.space ? (
        <Button size="xs" variant="outline" className="mt-3" onClick={props.onMoveProjects}>
          {t("common:moveProjectsHere")}
        </Button>
      ) : null}
    </div>
  );
}
