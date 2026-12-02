// FILE: InlineSlashCommandChip.tsx
// Purpose: Inline chip for app-level slash commands (`/goal`, `/automation`), so a
//          sent message echoes the exact token the composer showed while typing.
//          Mirrors InlineSkillChip, swapping the skill cube for the command glyph.
// Layer: Shared UI component
// Exports: InlineSlashCommandChip

import type { ReactNode } from "react";
import type { ComposerSlashCommand } from "~/composerSlashCommands";
import { MessageCircleIcon } from "~/lib/icons";
import { slashCommandIcon } from "~/lib/slashCommandIcons";
import {
  COMPOSER_INLINE_CHIP_INLINE_ICON_CLASS_NAME,
  COMPOSER_INLINE_SKILL_CHIP_CLASS_NAME,
  formatComposerSlashCommandChipLabel,
} from "../composerInlineChip";
import { InlineChipContent } from "../InlineChip";

/** The command's glyph, resolved outside render so the chip keeps a static component type. */
function slashCommandGlyph(command: ComposerSlashCommand): ReactNode {
  const Icon = slashCommandIcon(command, MessageCircleIcon);
  return <Icon aria-hidden="true" className={COMPOSER_INLINE_CHIP_INLINE_ICON_CLASS_NAME} />;
}

export function InlineSlashCommandChip(props: { command: ComposerSlashCommand }) {
  return (
    <span className={COMPOSER_INLINE_SKILL_CHIP_CLASS_NAME}>
      <InlineChipContent
        icon={slashCommandGlyph(props.command)}
        label={formatComposerSlashCommandChipLabel(props.command)}
      />
    </span>
  );
}
