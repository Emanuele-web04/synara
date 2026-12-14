import { useCreateProjectDialogStore } from "~/createProjectDialogStore";
import { useTranslation } from "~/i18n";
import type { Space } from "~/types";
import { SpaceIcon } from "./SpaceIcon";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "./ui/empty";

export function SpaceEmptyState(props: { space: Space; hasProjectsElsewhere: boolean }) {
  const { t } = useTranslation();
  const { space } = props;
  return (
    <Empty>
      <EmptyHeader className="w-full">
        <SpaceIcon icon={space.icon} className="mb-4 size-9" />
        <h1 className="max-w-full wrap-anywhere text-ui-xl font-semibold">{space.name}</h1>
        <EmptyDescription className="mt-2 text-ui-lg">
          {t("common:moveProjectsHereOrRightClickAProjectTo")}
        </EmptyDescription>
      </EmptyHeader>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button onClick={() => useCreateProjectDialogStore.getState().setOpen(true, space.id)}>
          {t("workspace:addFolder")}
        </Button>
        {props.hasProjectsElsewhere && (
          <Button
            variant="outline"
            onClick={() => useCreateProjectDialogStore.getState().setPickerSpaceId(space.id)}
          >
            {t("common:moveProjectsHere")}
          </Button>
        )}
      </div>
    </Empty>
  );
}
