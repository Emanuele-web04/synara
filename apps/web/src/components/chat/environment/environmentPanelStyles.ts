import { COMPACT_CHAT_MARKDOWN_COZY_CLASS_NAME } from "~/components/chatMarkdownSpacing";
import { COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";

export const ENVIRONMENT_PANEL_LABEL_CLASS_NAME = cn("font-normal", MUTED_LABEL_TEXT_CLASS_NAME);

export const ENVIRONMENT_PANEL_TITLE_CLASS_NAME = cn(ENVIRONMENT_PANEL_LABEL_CLASS_NAME, "text-ui");

export const ENVIRONMENT_PANEL_SECTION_LABEL_INLINE_CLASS_NAME = cn(
  ENVIRONMENT_PANEL_LABEL_CLASS_NAME,
  "text-ui-sm",
);

export const ENVIRONMENT_PANEL_SECTION_LABEL_CLASS_NAME = cn(
  ENVIRONMENT_PANEL_SECTION_LABEL_INLINE_CLASS_NAME,
  "px-2 py-1",
);

export const ENVIRONMENT_PANEL_MUTED_BODY_CLASS_NAME = cn(
  COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME,
  MUTED_LABEL_TEXT_CLASS_NAME,
);

export const ENVIRONMENT_PANEL_RECAP_MARKDOWN_CLASS_NAME = cn(
  ENVIRONMENT_PANEL_MUTED_BODY_CLASS_NAME,
  // Literal, not `!${...}`: Tailwind scans source text, so a template-built class emits no CSS.
  "text-[var(--color-text-foreground-tertiary)]!",
  "[&_strong]:font-medium [&_strong]:text-[var(--color-text-foreground-tertiary)]",
  "[&_:not(pre)>code]:!text-[var(--color-text-foreground-tertiary)]",
  COMPACT_CHAT_MARKDOWN_COZY_CLASS_NAME,
);
