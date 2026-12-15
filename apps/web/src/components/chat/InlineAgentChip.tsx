import { BotIcon } from "~/lib/icons";
import {
  COMPOSER_INLINE_AGENT_CHIP_CLASS_NAME,
  COMPOSER_INLINE_AGENT_CHIP_ICON_CLASS_NAME,
  resolveAgentChipColor,
} from "../composerInlineChip";
import { InlineChipContent } from "../InlineChip";
import { useTranslation } from "~/i18n";

export const InlineAgentChip = function InlineAgentChip(props: { alias: string; color: string }) {
  const { t } = useTranslation();

  const colors = resolveAgentChipColor(props.color);
  return (
    <span
      className={COMPOSER_INLINE_AGENT_CHIP_CLASS_NAME}
      style={{ backgroundColor: colors.bg, color: colors.text }}
    >
      <InlineChipContent
        icon={<BotIcon className={COMPOSER_INLINE_AGENT_CHIP_ICON_CLASS_NAME} />}
        label={t("chat:symbol2", { value0: props.alias })}
      />
    </span>
  );
};
