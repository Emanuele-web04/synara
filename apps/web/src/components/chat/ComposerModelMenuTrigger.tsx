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

const TRIGGER_TRAIT_LABEL_CLASS_NAME = cn("shrink-0", COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME);

export function ComposerModelMenuTrigger(props: {
  provider: ProviderKind;
  accountLabel?: string | null | undefined;
  accountName?: string | null | undefined;
  accountAccentColor?: string | undefined;
  modelLabel: string;
  statusLabel: string | null;
  hasTrailingEffortBars?: boolean | undefined;
  contextWindowLabel?: string | null | undefined;
  showsFastBadge: boolean;
  showsUltrafastBadge?: boolean | undefined;
  fastModeNotice?: FastModeNotice | null | undefined;
  collapseAccountName?: boolean | undefined;
  hideContextWindowLabel?: boolean | undefined;
  disabled?: boolean | undefined;
  isMenuOpen: boolean;
  openPlaceholderLabel?: string | null | undefined;
  shortcutLabel?: string | null | undefined;
}) {
  const { t } = useTranslation();

  const freezesLabel = props.isMenuOpen && Boolean(props.openPlaceholderLabel);
  // Opening must not move the trigger: Base UI cancels the open when mouseup lands outside it, so a resize eats the first click.
  const liveLabel = {
    modelLabel: props.modelLabel,
    statusLabel: props.statusLabel,
    contextWindowLabel: props.contextWindowLabel,
    showsFastBadge: props.showsFastBadge,
    showsUltrafastBadge: props.showsUltrafastBadge ?? false,
  };
  const [frozenLabel, setFrozenLabel] = useState<typeof liveLabel | null>(null);
  if (freezesLabel && frozenLabel === null) setFrozenLabel(liveLabel);
  if (!freezesLabel && frozenLabel !== null) setFrozenLabel(null);
  const label = freezesLabel && frozenLabel !== null ? frozenLabel : liveLabel;
  const [hasShownPlaceholder, setHasShownPlaceholder] = useState(false);
  if (freezesLabel && !hasShownPlaceholder) setHasShownPlaceholder(true);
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
        "min-w-0 max-w-full shrink justify-start gap-1.5 whitespace-nowrap px-2 sm:px-2.5 [&_svg]:mx-0",
        props.hasTrailingEffortBars && "pe-1 sm:pe-1",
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
