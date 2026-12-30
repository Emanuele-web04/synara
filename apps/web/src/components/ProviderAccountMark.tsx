import type { ProviderKind } from "@synara/contracts";
import type { CSSProperties } from "react";

import { normalizeProviderAccentColor } from "~/lib/providerInstancePresentation";
import { cn } from "~/lib/utils";

import { ProviderIcon } from "./ProviderIcon";

export function ProviderAccountIcon(props: {
  provider: ProviderKind;
  iconDataUrl?: string | undefined;
  className?: string | undefined;
}) {
  return props.iconDataUrl ? (
    <img
      alt=""
      aria-hidden="true"
      draggable={false}
      src={props.iconDataUrl}
      className={cn("object-contain", props.className)}
    />
  ) : (
    <ProviderIcon provider={props.provider} className={props.className} />
  );
}

export function ProviderAccountDot(props: {
  accentColor?: string | undefined;
  always?: boolean;
  className?: string;
}) {
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  if (!accentColor && !props.always) return null;
  return (
    <span
      aria-hidden="true"
      data-accent={accentColor}
      style={accentColor ? { backgroundColor: accentColor } : undefined}
      className={cn(
        "size-2 rounded-full ring-2 ring-popover",
        !accentColor && "bg-muted-foreground",
        props.className,
      )}
    />
  );
}

export function ProviderAccountAvatar(props: {
  provider: ProviderKind;
  accentColor?: string | undefined;
  iconDataUrl?: string | undefined;
  size?: "sm" | "md";
  className?: string;
}) {
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const size = props.size ?? "sm";
  return (
    <span
      data-accent={accentColor}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-muted/60 ring-1 ring-border/70",
        accentColor &&
          "bg-[color-mix(in_srgb,var(--account-accent)_14%,transparent)] ring-[color-mix(in_srgb,var(--account-accent)_45%,transparent)]",
        size === "md" ? "size-9" : "size-8",
        props.className,
      )}
      style={accentColor ? ({ "--account-accent": accentColor } as CSSProperties) : undefined}
    >
      <ProviderAccountIcon
        provider={props.provider}
        iconDataUrl={props.iconDataUrl}
        className={size === "md" ? "size-4.5" : "size-4"}
      />
    </span>
  );
}
