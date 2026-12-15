// FILE: controls.tsx
// Purpose: The SynMate kit's small controls, thin wrappers over Synara's primitives: capsule
//          buttons (ui/button; the primary one is an ink pill), round icon buttons
//          (ui/icon-button), a capsule text field (ui/input), the status chip
//          (ui/status-chip), HoloBot's dots, titled field, pane and a pane's top strip.
//          Switches and choices are Synara's own (ui/switch, the settings controls).
// Layer: SynMate kit
// Exports: CapsuleButton, ButtonKind, RetryButton, IconButton, StatusChip, Tone, Dot, DotTone,
//          TextField, Field, Pane, Strip

import { useId, type ComponentProps, type ReactNode, type Ref } from "react";

import { Button } from "~/components/ui/button";
import { IconButton as UiIconButton } from "~/components/ui/icon-button";
import { Input } from "~/components/ui/input";
import { LiveStatusSpinner } from "~/components/ui/spinner";
import { StatusChip as SharedStatusChip } from "~/components/ui/status-chip";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { Icon, type IconName } from "./Icon";
import "./holobot.css";

// ── Buttons ──────────────────────────────────────────────────────────

/** primary: an ink pill; normal: a quiet filled capsule; danger: red ink on the same fill; ghost: no fill until hovered. */
export type ButtonKind = "primary" | "normal" | "danger" | "ghost";

type ButtonVariant = ComponentProps<typeof Button>["variant"];

/** Each kind on ui/button's closest variant; only the ink pill and the red ink are the kit's. */
const KIND: Record<ButtonKind, { readonly variant: ButtonVariant; readonly className?: string }> = {
  primary: {
    variant: "default",
    className: "bg-foreground text-background [:hover,[data-pressed]]:bg-foreground/88",
  },
  normal: { variant: "subtle" },
  danger: { variant: "subtle", className: "text-destructive" },
  ghost: { variant: "ghost" },
};

export function CapsuleButton({
  kind,
  chosen,
  compact,
  small,
  loading,
  disabled,
  className,
  children,
  ...rest
}: Omit<ComponentProps<typeof Button>, "variant" | "size" | "shape"> & {
  readonly kind: ButtonKind;
  /** The answer that was chosen: keeps full opacity and an outline. */
  readonly chosen?: boolean | undefined;
  /** A 28 px pill. */
  readonly compact?: boolean | undefined;
  /** A 24 px pill. */
  readonly small?: boolean | undefined;
  /** Its action is under way: a spinner before the label, and it cannot be pressed again. */
  readonly loading?: boolean | undefined;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
  readonly children: ReactNode;
}) {
  const { variant, className: kindClassName } = KIND[kind];
  return (
    <Button
      variant={variant}
      size={small ? "xs" : compact ? "sm" : "default"}
      shape="capsule"
      className={cn(
        "hb-btn",
        // A capsule keeps its label off the round ends: about half its height on each side.
        small ? "px-3" : compact ? "px-3.5" : "px-4",
        kindClassName,
        chosen && "ring-1 ring-foreground/45 ring-inset disabled:opacity-100",
        className,
      )}
      data-chosen={chosen || undefined}
      data-kind={kind}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <LiveStatusSpinner className="size-3.5" /> : null}
      {children}
    </Button>
  );
}

/** Try again after something failed to load: one quiet capsule, one size, one word. */
export function RetryButton({ onClick }: { readonly onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <CapsuleButton kind="normal" compact onClick={onClick}>
      {t("common:common_retry")}
    </CapsuleButton>
  );
}

/** A round icon button on the quiet fill (card), or with none (ghost). The label is its name
 * and tooltip. */
export function IconButton({
  icon,
  label,
  kind = "card",
  className,
  ...rest
}: Omit<
  ComponentProps<typeof UiIconButton>,
  "children" | "label" | "variant" | "size" | "shape" | "tooltip"
> & {
  readonly icon: IconName;
  readonly label: string;
  readonly kind?: "card" | "ghost";
}) {
  return (
    <UiIconButton
      label={label}
      tooltip={label}
      variant={kind === "card" ? "circle" : "ghost"}
      size="icon"
      shape="capsule"
      className={cn("hb-icon-btn", className)}
      {...rest}
    >
      <Icon name={icon} />
    </UiIconButton>
  );
}

// ── Chips, counts and dots ───────────────────────────────────────────

/** Color family of a status chip or a dot (holobot.css maps a dot's `data-tone`). */
export type Tone = "muted" | "active" | "attention" | "good" | "bad";

/** Each tone in the colors of Synara's own Tasks pills (TaskGlyphs' STATUS_TONE), except
 * running work: the kit's blue, as the sidebar's working dot, not the theme accent. */
const STATUS_PILL: Record<Tone, string> = {
  muted: "bg-muted text-muted-foreground",
  active: "bg-[var(--hb-tone-active-fill)] text-[var(--hb-tone-active-text)]",
  attention: "bg-warning/14 text-warning",
  good: "bg-success/12 text-success",
  bad: "bg-status-failure/12 text-status-failure",
};

/** Where work stands, as Synara's shared status pill: a dot and the state, the dot pulsing
 * while the work runs; a touch roomier than the shared one. The kit's one chip. */
export function StatusChip({ tone, label }: { readonly tone: Tone; readonly label: string }) {
  return (
    <SharedStatusChip
      variant="pill"
      pulse={tone === "active"}
      className={cn("h-6 px-2.5", STATUS_PILL[tone])}
    >
      {label}
    </SharedStatusChip>
  );
}

export type DotTone = Tone;

export function Dot({ tone, small }: { readonly tone: DotTone; readonly small?: boolean }) {
  return <span className={cn("hb-dot", small && "hb-dot--sm")} data-tone={tone} aria-hidden />;
}

// ── Fields ───────────────────────────────────────────────────────────

/** A one-line text field in a capsule (ui/input), its value as a string. */
export function TextField({
  value,
  onChange,
  ...rest
}: Omit<ComponentProps<typeof Input>, "onChange" | "value" | "shape"> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Input
      type="text"
      shape="capsule"
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      {...rest}
    />
  );
}

/** A titled part of a form: a small title, an optional hint under it, then the control. */
export function Field({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string | undefined;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="hb-field" aria-labelledby={id}>
      <div>
        <h3 id={id} className="text-ui font-medium leading-snug text-foreground">
          {title}
        </h3>
        {hint ? <p className="text-ui-sm leading-normal text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

// ── Panes ────────────────────────────────────────────────────────────

/** A pane of the window: a column filling its height, a hairline on the side it borders. */
export function Pane({
  edge = "none",
  width = "fill",
  className,
  children,
}: {
  readonly edge?: "left" | "none";
  readonly width?: "sessions" | "fill";
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "hb-pane",
        `hb-pane--${width}`,
        edge !== "none" && `hb-pane--edge-${edge}`,
        className,
      )}
    >
      {children}
    </section>
  );
}

/** A pane's top strip: `leading` left, `trailing` right, an empty middle between them. */
export function Strip({
  leading,
  trailing,
  className,
}: {
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly className?: string;
}) {
  return (
    <header className={cn("hb-strip", className)}>
      <div className="hb-strip__leading">{leading}</div>
      <div className="hb-strip__center" />
      <div className="hb-strip__trailing">{trailing}</div>
    </header>
  );
}
