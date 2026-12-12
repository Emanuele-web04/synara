// FILE: SettingControls.tsx
// Purpose: Reusable settings row controls (reset button, select, segmented control).
// Layer: Settings UI components
// Exports: SettingResetButton, SettingsSelectControl, SettingsSegmentedControl,
//          useSettingsRestoreSignal

import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Select, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { ResetIcon } from "~/lib/icons";
import { SETTINGS_CONTROL_RADIUS_CLASS_NAME } from "~/settingsPanelStyles";
import { SettingsSelectPopup } from "./SettingsPanelPrimitives";

export function useSettingsRestoreSignal(epoch: number, onRestore: () => void): void {
  const previousEpochRef = useRef(epoch);
  const restore = useEffectEvent(onRestore);

  useEffect(() => {
    if (previousEpochRef.current === epoch) return;
    previousEpochRef.current = epoch;
    restore();
  }, [epoch]);
}

export function SettingResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("settings:resetToDefault", { setting: label })}
            className="size-5 rounded-lg p-0 text-muted-foreground hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onClick();
            }}
          >
            <ResetIcon className="size-3" />
          </Button>
        }
      />
      <TooltipPopup side="top">{t("common:theme_resetToDefault")}</TooltipPopup>
    </Tooltip>
  );
}

export function SettingsSelectControl({
  value,
  disabled,
  onValueChange,
  ariaLabel,
  triggerClassName: triggerClassNameProp,
  valueContent,
  children,
}: {
  value: string | null;
  disabled?: boolean;
  onValueChange: (value: string) => void;
  ariaLabel: string;
  triggerClassName?: string;
  valueContent: ReactNode;
  children: ReactNode;
}) {
  const triggerClassName = triggerClassNameProp ?? "w-full sm:w-44";
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
    >
      <SelectTrigger
        className={cn(
          SETTINGS_CONTROL_RADIUS_CLASS_NAME,
          "min-w-0 max-w-full motion-reduce:transition-none",
          triggerClassName,
        )}
        aria-label={ariaLabel}
      >
        <SelectValue>{valueContent}</SelectValue>
      </SelectTrigger>
      <SettingsSelectPopup>{children}</SettingsSelectPopup>
    </Select>
  );
}

export type SettingsSegmentedOption<T extends string> = {
  value: T;
  label: string;
};

/** Inline row of toggle buttons used in place of a select when there are only a
 *  handful of mutually exclusive options (e.g. UI density, follow-up behavior).
 *  The active option reads as a filled pill; the rest stay quiet until hovered. */
export function SettingsSegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  disabled,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly SettingsSegmentedOption<T>[];
  ariaLabel: string;
  /** While the value is being saved elsewhere (a server-owned setting). */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const radioItemProps = useRadioGroupKeyboardNav({
    values: options.map((option) => option.value),
    value,
    onValueChange,
  });
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className="inline-flex w-full min-w-0 max-w-full flex-wrap items-center gap-1 sm:w-auto"
    >
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <Button
            key={option.value}
            role="radio"
            aria-checked={isActive}
            size="sm"
            variant={isActive ? "secondary" : "ghost"}
            className={cn(
              SETTINGS_CONTROL_RADIUS_CLASS_NAME,
              "h-auto min-h-8 max-w-full flex-auto whitespace-normal wrap-anywhere sm:h-auto sm:flex-initial pointer-coarse:min-h-11",
              !isActive && "text-muted-foreground",
            )}
            disabled={disabled}
            onClick={() => onValueChange(option.value)}
            {...radioItemProps(option.value)}
          >
            {t(option.label)}
          </Button>
        );
      })}
    </div>
  );
}
