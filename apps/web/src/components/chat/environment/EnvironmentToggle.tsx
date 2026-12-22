import { PanelTopOpenIcon } from "~/lib/icons";
import { SurfacePanelToggle, type SurfacePanelToggleState } from "../chatHeaderControls";
import { useTranslation } from "~/i18n";

export type EnvironmentToggleState = SurfacePanelToggleState;

export function EnvironmentToggle({ environment }: { environment: EnvironmentToggleState }) {
  const { t } = useTranslation();
  return (
    <SurfacePanelToggle
      state={environment}
      icon={PanelTopOpenIcon}
      ariaLabel={t("chat:environment_togglePanel")}
      tooltip={t("chat:general_environmentPanel")}
    />
  );
}
