import { useCreateProjectDialogStore } from "~/createProjectDialogStore";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { SIDEBAR_EMPTY_STATE_CLASS_NAME } from "~/sidebarRowStyles";
import type { Space } from "~/types";
import { SpaceIcon } from "./SpaceIcon";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "./ui/empty";

export function SpaceEmptyState(props: {
  /** `null` renders the Void state. */
  space: Space | null;
  landing?: boolean;
  /** Whether any project exists outside this Space — i.e. whether there is anything to file. */
  hasProjectsElsewhere: boolean;
}) {
  const { t } = useTranslation();

  if (!props.space && !props.hasProjectsElsewhere) {
    return <p className={SIDEBAR_EMPTY_STATE_CLASS_NAME}>{t("common:emptyStates_noProjects")}</p>;
  }

  const { space, landing } = props;
  const actions = space && (
    <div
      className={cn(
        "flex items-center justify-center",
        landing ? "flex-wrap gap-2" : "mt-3 flex-col gap-1",
      )}
    >
      <Button
        size={landing ? "default" : "sm"}
        onClick={() => useCreateProjectDialogStore.getState().setOpen(true)}
      >
        {t("workspace:addFolder")}
      </Button>
      {props.hasProjectsElsewhere && (
        <Button
          size={landing ? "default" : "xs"}
          variant={landing ? "outline" : "ghost"}
          onClick={() => useCreateProjectDialogStore.getState().setPickerSpaceId(space.id)}
        >
          {t("common:moveProjectsHere")}
        </Button>
      )}
    </div>
  );
  const description = space
    ? t("common:moveProjectsHereOrRightClickAProjectTo")
    : t("common:newAndUnassignedProjectsAppearHere");
  if (landing && space) {
    return (
      <Empty>
        <EmptyHeader className="w-full">
          <SpaceIcon icon={space.icon} className="mb-4 size-9" />
          <h1 className="max-w-full wrap-anywhere text-ui-xl font-semibold">{space.name}</h1>
          <EmptyDescription className="mt-2 text-ui-lg">{description}</EmptyDescription>
        </EmptyHeader>
        {actions}
      </Empty>
    );
  }
  return (
    <div className="px-2 pt-4 pb-1 text-center">
      <p className="wrap-anywhere text-ui text-muted-foreground">
        {space ? t("common:isEmpty", { value0: space.name }) : t("common:voidIsEmpty")}
      </p>
      <p className="mx-auto mt-1 max-w-52 text-ui-xs leading-4 text-[var(--color-text-foreground-tertiary)]">
        {description}
      </p>
      {actions}
    </div>
  );
}
