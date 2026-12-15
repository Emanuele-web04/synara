import {
  normalizeProviderAccentColor,
  PROVIDER_ACCENT_COLOR_SWATCHES,
} from "~/lib/providerInstancePresentation";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

export function ProviderAccentColorControl(props: {
  value: string | undefined;
  onChange: (accentColor: string | undefined) => void;
  accountLabel: string;
}) {
  const { t } = useTranslation();

  const selected = normalizeProviderAccentColor(props.value);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {PROVIDER_ACCENT_COLOR_SWATCHES.map((color) => {
        const isSelected = selected === color;
        return (
          <button
            key={color}
            type="button"
            aria-label={t("settings:accentColorFor", {
              value0: color,
              value1: props.accountLabel,
            })}
            aria-pressed={isSelected}
            className={cn(
              "size-5 cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-background transition-shadow focus-visible:ring-2 focus-visible:ring-ring/60",
              isSelected && "ring-2 ring-foreground/70",
            )}
            style={{ backgroundColor: color }}
            onClick={() => props.onChange(isSelected ? undefined : color)}
          />
        );
      })}
      {selected ? (
        <button
          type="button"
          className="ms-1 cursor-pointer text-ui-sm text-muted-foreground hover:text-foreground"
          onClick={() => props.onChange(undefined)}
        >
          {t("chat:clear")}
        </button>
      ) : null}
    </div>
  );
}
