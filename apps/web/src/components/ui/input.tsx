"use client";

import { Input as InputPrimitive } from "@base-ui/react/input";
import { forwardRef, type ComponentPropsWithoutRef } from "react";

import { cn } from "~/lib/utils";
import { SOFT_SURFACE_FILL_CLASS_NAME, GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { BUTTON_GROUP_SURFACE_CLASS_NAME } from "./button-group";

type InputControlSize = "xs" | "sm" | "default" | "lg";

type InputProps = Omit<ComponentPropsWithoutRef<typeof InputPrimitive>, "size"> & {
  // "xs" is the dense 24px field of tool panels (the canvas inspector), on the xs buttons' radius.
  size?: InputControlSize | number;
  // "soft" gives the field a faint filled background instead of the default
  // surface-matching fill, so it reads as an input even on a flush card.
  variant?: "default" | "soft";
  // "capsule" rounds the field into a pill, to sit beside capsule button groups.
  shape?: "default" | "capsule";
  unstyled?: boolean;
  nativeInput?: boolean;
};

const INPUT_CONTROL_BASE_CLASS_NAME =
  "relative inline-flex w-full min-h-9 items-center rounded-lg border border-border bg-background text-ui text-foreground has-aria-invalid:border-destructive/30 has-focus-visible:has-aria-invalid:border-destructive/50 has-focus-visible:border-[color:var(--color-border-heavy)] has-autofill:bg-foreground/4 has-disabled:opacity-64 sm:min-h-8 sm:text-ui dark:bg-input/32 dark:has-autofill:bg-foreground/8";

const INPUT_CONTROL_SIZE_CLASS_NAMES: Record<InputControlSize, string> = {
  xs: "min-h-7 rounded-sm text-ui-sm sm:min-h-6 sm:text-ui-sm",
  sm: "min-h-8 rounded-md sm:min-h-7",
  default: "",
  lg: "min-h-10 sm:min-h-9",
};

/**
 * `filled`: no border at rest, the soft secondary fill of the app's `subtle` buttons instead
 * (the canvas inspector's dense fields). Focus still draws the control's focus border.
 */
const INPUT_CONTROL_FILLED_CLASS_NAME =
  "border-transparent bg-[var(--color-background-button-secondary)] motion-safe:transition-colors hover:bg-foreground/8 dark:bg-[var(--color-background-button-secondary)]";

/**
 * The input control's chrome (border, fill, focus and disabled states) at one of its sizes, for
 * a composite field that holds an input among other parts (a number field with a scrub handle,
 * a colour value beside its swatch) and so cannot render `<Input>` itself. `filled` is the
 * borderless soft-fill look.
 */
export function inputControlClassName(
  size: InputControlSize = "default",
  { filled = false }: { filled?: boolean } = {},
): string {
  return cn(
    GLASS_RAISED_SURFACE_CLASS_NAME,
    INPUT_CONTROL_BASE_CLASS_NAME,
    INPUT_CONTROL_SIZE_CLASS_NAMES[size],
    filled && INPUT_CONTROL_FILLED_CLASS_NAME,
  );
}

// Forward refs so the browser address bar can autofocus and select reliably.
const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    className,
    size: sizeProp,
    variant: variantProp,
    shape: shapeProp,
    unstyled: unstyledProp,
    nativeInput: nativeInputProp,
    style,
    ...props
  },
  ref,
) {
  const size = sizeProp ?? "default";
  const variant = variantProp ?? "default";
  const shape = shapeProp ?? "default";
  const unstyled = unstyledProp ?? false;
  const nativeInput = nativeInputProp ?? false;
  const inputClassName = cn(
    "font-system-ui h-full w-full min-w-0 rounded-[inherit] border-0 bg-transparent px-3 py-1.5 text-ui leading-normal outline-none placeholder:text-[var(--color-text-foreground-tertiary)] [transition:background-color_5000000s_ease-in-out_0s] sm:text-ui",
    // The ring sits on the field itself: the wrapper's border tint alone reads under 3:1.
    !unstyled &&
      "focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)] focus-visible:ring-inset",
    !unstyled && size === "default" && "sm:py-1",
    size === "xs" && "px-2 py-0.5 text-ui-sm sm:text-ui-sm",
    size === "sm" && "px-2.5 py-1 text-ui-sm sm:text-ui-sm",
    size === "lg" && "px-3.5 py-2 sm:py-1.5",
    shape === "capsule" && "px-4",
    props.type === "search" &&
      "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none [&::-webkit-search-results-button]:appearance-none [&::-webkit-search-results-decoration]:appearance-none",
    props.type === "file" &&
      "text-muted-foreground file:me-3 file:bg-transparent file:font-medium file:text-ui-sm file:text-foreground",
  );

  // `cn` always returns a string; an empty one must become `undefined` so the
  // wrapper renders without a `class` attribute at all (unstyled callers).
  const capsule = shape === "capsule";
  const controlClassName = cn(
    !unstyled &&
      `${capsule ? "" : GLASS_RAISED_SURFACE_CLASS_NAME} ${INPUT_CONTROL_BASE_CLASS_NAME}`,
    typeof size === "string" && INPUT_CONTROL_SIZE_CLASS_NAMES[size],
    variant === "soft" && SOFT_SURFACE_FILL_CLASS_NAME,
    className,
    // Last, so a caller's own radius or fill (the browser chrome's rounded-lg) cannot square the
    // capsule off or tint it differently from the button groups beside it. It skips the raised
    // glass tint for the same reason: on a translucent window it keeps the groups' faint material.
    capsule &&
      cn(BUTTON_GROUP_SURFACE_CLASS_NAME, "dark:bg-[var(--color-background-button-secondary)]"),
  );

  return (
    <span
      className={controlClassName === "" ? undefined : controlClassName}
      data-size={size}
      data-slot="input-control"
    >
      {nativeInput ? (
        <input
          className={inputClassName}
          data-slot="input"
          size={typeof size === "number" ? size : undefined}
          ref={ref}
          style={typeof style === "function" ? undefined : style}
          {...props}
        />
      ) : (
        <InputPrimitive
          className={inputClassName}
          data-slot="input"
          size={typeof size === "number" ? size : undefined}
          ref={ref}
          style={style}
          {...props}
        />
      )}
    </span>
  );
});

export { Input, type InputProps };
