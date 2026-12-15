"use client";

import { Input as InputPrimitive } from "@base-ui/react/input";
import { forwardRef, type ComponentPropsWithoutRef } from "react";

import { cn } from "~/lib/utils";
import { SOFT_SURFACE_FILL_CLASS_NAME, GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { BUTTON_GROUP_SURFACE_CLASS_NAME } from "./button-group";

type InputControlSize = "xs" | "sm" | "default" | "lg";

type InputProps = Omit<ComponentPropsWithoutRef<typeof InputPrimitive>, "size"> & {
  size?: InputControlSize | number;
  variant?: "default" | "soft";
  shape?: "default" | "capsule";
  unstyled?: boolean;
  nativeInput?: boolean;
};

const INPUT_CONTROL_BASE_CLASS_NAME =
  "relative inline-flex w-full min-h-9 items-center rounded-lg border border-border bg-background text-ui text-foreground has-aria-invalid:border-destructive/30 has-focus-visible:has-aria-invalid:border-destructive/50 has-focus-visible:border-[color:var(--color-border-heavy)] has-autofill:bg-foreground/4 has-disabled:opacity-64 sm:min-h-8 sm:text-ui dark:bg-input/32 dark:has-autofill:bg-foreground/8";

const INPUT_CONTROL_SIZE_CLASS_NAMES: Record<InputControlSize, string> = {
  xs: "min-h-7 rounded-sm text-ui-sm sm:min-h-6 sm:text-ui-sm",
  sm: "min-h-8 sm:min-h-7",
  default: "",
  lg: "min-h-10 sm:min-h-9",
};

const INPUT_CONTROL_FILLED_CLASS_NAME =
  "border-transparent bg-[var(--color-background-button-secondary)] transition-colors hover:bg-[var(--color-background-button-secondary-hover)] dark:bg-[var(--color-background-button-secondary)]";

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
    !unstyled &&
      "focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)] focus-visible:ring-inset",
    size === "xs" && "px-2 py-0.5 text-ui-sm sm:text-ui-sm",
    size === "sm" && "px-2.5 py-1 text-ui-sm sm:text-ui-sm",
    size === "lg" && "px-3.5 py-2",
    shape === "capsule" && "px-4",
    props.type === "search" &&
      "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none [&::-webkit-search-results-button]:appearance-none [&::-webkit-search-results-decoration]:appearance-none",
    props.type === "file" &&
      "text-muted-foreground file:me-3 file:bg-transparent file:font-medium file:text-ui-sm file:text-foreground",
  );

  const capsule = shape === "capsule";
  const controlClassName = cn(
    !unstyled &&
      `${capsule ? "" : GLASS_RAISED_SURFACE_CLASS_NAME} ${INPUT_CONTROL_BASE_CLASS_NAME}`,
    typeof size === "string" && INPUT_CONTROL_SIZE_CLASS_NAMES[size],
    variant === "soft" && SOFT_SURFACE_FILL_CLASS_NAME,
    className,
    // Last, so a caller's radius or fill cannot square off or tint the capsule; it skips the raised glass tint to match button groups.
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
