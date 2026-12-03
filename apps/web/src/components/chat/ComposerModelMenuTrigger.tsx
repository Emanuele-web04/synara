// FILE: ComposerModelMenuTrigger.tsx
// Purpose: The composer footer's "provider icon · model · effort" menu trigger, shared by
//   every picker that opens from it so label degradation and the shortcut tooltip stay identical.
// Layer: Chat composer presentation
// Depends on: menu/tooltip primitives, provider icons, and composer picker text tokens.

import type { ProviderKind } from "@synara/contracts";
import { useState } from "react";

import type { FastModeNotice } from "~/lib/fastModeState";
import { UltrafastModeIcon } from "~/lib/icons";
import { FastModeBadgeIcon } from "./FastModeBadgeIcon";
import { cn } from "~/lib/utils";
import { ProviderAccountDot } from "../ProviderAccountMark";
import { PROVIDER_ICON_COMPONENT_BY_PROVIDER } from "../ProviderIcon";
import { Button } from "../ui/button";
import { MenuTrigger } from "../ui/menu";
import { ShortcutKbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME,
  COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME,
  COMPOSER_PICKER_TRIGGER_TEXT_CLASS_NAME,
} from "./composerPickerStyles";
import { getProviderIconClassName } from "./ProviderModelPicker";
import { useTranslation } from "~/i18n";
import type { ComposerOrderedEffortLadder } from "./composerTraits";

// Effort and context window ("High", "1M") share one muted tone after the model name.
const TRIGGER_TRAIT_LABEL_CLASS_NAME = cn("shrink-0", COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME);

// Must render inside a `Menu`. `collapseAccountName` / `hideContextWindowLabel` are the
// narrow-composer degradation steps: the text moves to title/sr-only so assistive tech keeps
// it. The model and effort names always stay visible; the model name ellipsizes instead.
export function ComposerModelMenuTrigger(props: {
  provider: ProviderKind;
  /** Set while the provider has several accounts, to tell which one the composer runs in. */
  accountLabel?: string | null | undefined;
  /** The account's own name, written before the model while the provider has several. */
  accountName?: string | null | undefined;
  accountAccentColor?: string | undefined;
  modelLabel: string;
  statusLabel: string | null;
  effortLevels?: ComposerOrderedEffortLadder["levels"] | undefined;
  contextWindowLabel?: string | null | undefined;
  showsFastBadge: boolean;
  /** Codex Ultrafast is on; its stacked bolt replaces the Fast badge. */
  showsUltrafastBadge?: boolean | undefined;
  /** Fast mode was requested but is not serving; the badge turns into a muted outline. */
  fastModeNotice?: FastModeNotice | null | undefined;
  /** Narrow footer: the account name collapses to its colored dot. */
  collapseAccountName?: boolean | undefined;
  /** Narrow footer: the context-window label ("1M") hides. */
  hideContextWindowLabel?: boolean | undefined;
  disabled?: boolean | undefined;
  isMenuOpen: boolean;
  /** Laid over the model/effort text while the menu is open. The text underneath stays in
   *  place, invisible and frozen at its open-time value, so it keeps sizing the pill:
   *  tuning effort in the open panel cannot resize the trigger and drag the popup sideways. */
  openPlaceholderLabel?: string | null | undefined;
  shortcutLabel?: string | null | undefined;
}) {
  const { t } = useTranslation();

  const freezesLabel = props.isMenuOpen && Boolean(props.openPlaceholderLabel);
  // Opening must not move the trigger at all: Base UI opens on mousedown and cancels the
  // open when the matching mouseup lands outside the trigger, so a resize under the cursor
  // eats the first click.
  const liveLabel = {
    modelLabel: props.modelLabel,
    statusLabel: props.statusLabel,
    effortLevels: props.effortLevels,
    contextWindowLabel: props.contextWindowLabel,
    showsFastBadge: props.showsFastBadge,
    showsUltrafastBadge: props.showsUltrafastBadge ?? false,
  };
  const [frozenLabel, setFrozenLabel] = useState<typeof liveLabel | null>(null);
  if (freezesLabel && frozenLabel === null) setFrozenLabel(liveLabel);
  if (!freezesLabel && frozenLabel !== null) setFrozenLabel(null);
  const label = freezesLabel && frozenLabel !== null ? frozenLabel : liveLabel;
  // The label only plays its entry once it has actually been covered, never on mount.
  const [hasShownPlaceholder, setHasShownPlaceholder] = useState(false);
  if (freezesLabel && !hasShownPlaceholder) setHasShownPlaceholder(true);
  // The effort name replays the label entry each time it changes, never on mount.
  const [initialStatusLabel] = useState(label.statusLabel);
  const [hasStatusLabelChanged, setHasStatusLabelChanged] = useState(false);
  if (!hasStatusLabelChanged && label.statusLabel !== initialStatusLabel) {
    setHasStatusLabelChanged(true);
  }
  const ProviderIcon = PROVIDER_ICON_COMPONENT_BY_PROVIDER[props.provider];
  const hiddenTriggerTitle = [
    props.accountLabel,
    props.hideContextWindowLabel ? props.contextWindowLabel : null,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" · ");

  const triggerButton = (
    <Button
      size="sm"
      variant="chrome"
      disabled={props.disabled ?? false}
      className={cn(
        "min-w-0 max-w-full shrink justify-start gap-1.5 whitespace-nowrap [&_svg]:mx-0",
        // Effort bars follow the label like one more word, so the trailing padding goes.
        props.effortLevels ? "ps-2 pe-0.5 sm:ps-2.5" : "px-2 sm:px-2.5",
        COMPOSER_PICKER_TRIGGER_TEXT_CLASS_NAME,
        COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME,
      )}
      aria-label={t("chat:modelEffort_changeModelAndReasoning")}
      {...(hiddenTriggerTitle.length > 0 ? { title: hiddenTriggerTitle } : {})}
    />
  );

  const triggerContent = (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="relative flex min-w-0 items-center">
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 overflow-hidden",
            freezesLabel ? "invisible" : hasShownPlaceholder && "composer-trigger-label-enter",
          )}
        >
          <ProviderIcon
            aria-hidden="true"
            className={cn(
              // opacity-100 opts out of the Button base's [&_svg]:opacity-80 dimming.
              "size-3.5 shrink-0 opacity-100",
              getProviderIconClassName(props.provider, "text-[var(--color-text-foreground)]"),
            )}
          />
          <ProviderAccountDot
            accentColor={props.accountAccentColor}
            className="-ms-1 size-1.5 shrink-0 self-start ring-0"
          />
          {props.accountName ? (
            props.collapseAccountName ? (
              <span className="sr-only">{props.accountLabel}</span>
            ) : (
              <span
                className={cn("max-w-24 shrink-0 truncate", COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME)}
              >
                {props.accountName}
              </span>
            )
          ) : null}
          <span
            data-composer-model-label=""
            className="min-w-0 truncate text-[var(--color-text-foreground)]"
          >
            {label.modelLabel}
          </span>
          {label.showsUltrafastBadge ? (
            <>
              <UltrafastModeIcon className="text-[var(--color-text-foreground)]" />
              <span className="sr-only">{t("chat:traitsPicker_ultrafast")}</span>
            </>
          ) : label.showsFastBadge ? (
            <FastModeBadgeIcon
              notice={props.fastModeNotice}
              className="size-3.5 shrink-0 text-[var(--color-text-foreground)] opacity-100"
            />
          ) : null}
          {label.statusLabel ? (
            // The trigger's group is right-anchored, so a wider effort grows it leftward
            // and the bars stay under a stationary wheel pointer without reserved width.
            <span
              key={label.statusLabel}
              className={cn(
                TRIGGER_TRAIT_LABEL_CLASS_NAME,
                hasStatusLabelChanged && "composer-trigger-label-enter",
              )}
            >
              {label.statusLabel}
            </span>
          ) : null}
          {label.contextWindowLabel ? (
            <span
              className={props.hideContextWindowLabel ? "sr-only" : TRIGGER_TRAIT_LABEL_CLASS_NAME}
            >
              {label.contextWindowLabel}
            </span>
          ) : null}
        </span>
        {freezesLabel ? (
          <span
            className={cn(
              "composer-trigger-label-enter absolute inset-0 truncate text-center",
              COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME,
            )}
          >
            {props.openPlaceholderLabel}
          </span>
        ) : null}
      </span>
    </span>
  );

  if (!props.shortcutLabel) {
    return <MenuTrigger render={triggerButton}>{triggerContent}</MenuTrigger>;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<MenuTrigger render={triggerButton} />}>
        {triggerContent}
      </TooltipTrigger>
      {!props.isMenuOpen ? (
        <TooltipPopup side="top" sideOffset={6} variant="picker">
          <span className="inline-flex items-center gap-2 px-1 py-0.5">
            <span>{t("chat:providerModelPicker_changeModel")}</span>
            <ShortcutKbd shortcutLabel={props.shortcutLabel} className="h-4 min-w-4 text-ui-2xs" />
          </span>
        </TooltipPopup>
      ) : null}
    </Tooltip>
  );
}
