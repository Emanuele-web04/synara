// FILE: SpaceEmptyState.tsx
// Purpose: The one empty state for the sidebar project list, across Void and custom Spaces.
// Layer: Sidebar / Spaces UI
// Why: Void and custom Spaces each had their own empty state (plain centred text vs. a dashed
//      card with an icon bubble), so the list changed character as you moved between tabs.
//      One component, one voice: a title, a line of orientation, and an action only where
//      there is something to do.

import { SIDEBAR_EMPTY_STATE_CLASS_NAME } from "~/sidebarRowStyles";
import type { Space } from "~/types";
import { SpaceIcon } from "./SpaceIcon";
import { Button } from "./ui/button";
import { useTranslation } from "~/i18n";

export function SpaceEmptyState(props: {
  /** `null` renders the Void state. */
  space: Space | null;
  landing?: boolean;
  /** Whether any project exists outside this Space — i.e. whether there is anything to file. */
  hasProjectsElsewhere: boolean;
  onAddProject: () => void;
  onMoveProjects: () => void;
}) {
  const { t } = useTranslation();

  if (!props.space && !props.hasProjectsElsewhere) {
    return <p className={SIDEBAR_EMPTY_STATE_CLASS_NAME}>{t("common:emptyStates_noProjects")}</p>;
  }

  const title = props.space
    ? t("common:isEmpty", { value0: props.space.name })
    : t("common:voidIsEmpty");

  return (
    <div className="px-2 pt-4 pb-1 text-center">
      {props.landing && props.space ? (
        <>
          <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl border bg-muted/40 shadow-xs">
            <SpaceIcon icon={props.space.icon} className="size-6" />
          </div>
          <h1 className="max-w-sm wrap-anywhere text-ui-lg font-medium">{props.space.name}</h1>
        </>
      ) : (
        <p className="wrap-anywhere text-ui text-muted-foreground">{title}</p>
      )}
      <p className="mx-auto mt-1 max-w-52 text-ui-xs leading-4 text-[var(--color-text-foreground-tertiary)]">
        {props.space
          ? t("common:moveProjectsHereOrRightClickAProjectTo")
          : t("common:newAndUnassignedProjectsAppearHere")}
      </p>
      {props.space && (
        <Button size="sm" className="mx-auto mt-3 flex" onClick={props.onAddProject}>
          {t("workspace:addFolder")}
        </Button>
      )}
      {props.space && props.hasProjectsElsewhere ? (
        <Button size="xs" variant="ghost" className="mt-1" onClick={props.onMoveProjects}>
          {t("common:moveProjectsHere")}
        </Button>
      ) : null}
    </div>
  );
}
