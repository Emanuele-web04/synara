import { useTranslation } from "~/i18n";

import { pluralize } from "@synara/shared/text";

import { BotIcon } from "~/lib/icons";
import { ComposerCapsule } from "./ComposerCapsule";
import { COMPOSER_STACKED_PANEL_ICON_CLASS_NAME } from "./composerStackedPanelStyles";

interface ComposerRunningAgentsCapsuleProps {
  count: number;
  onShow?: (() => void) | undefined;
}

export function ComposerRunningAgentsCapsule({ count, onShow }: ComposerRunningAgentsCapsuleProps) {
  const { t } = useTranslation();

  return (
    <ComposerCapsule
      icon={<BotIcon className={COMPOSER_STACKED_PANEL_ICON_CLASS_NAME} />}
      onClick={onShow}
      testId="running-agents-capsule"
    >
      {count} {pluralize(count, "agent")} {t("chat:running")}
    </ComposerCapsule>
  );
}
