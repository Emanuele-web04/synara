import { type HTMLAttributes, type ReactNode, type Ref } from "react";

import { cn } from "~/lib/utils";
import { ComposerStackedHeaderFrame } from "./ComposerColumnFrame";
import { COMPOSER_STACKED_PANEL_CHROME_CLASS_NAME } from "./composerStackedPanelStyles";

export { COMPOSER_STACKED_PANEL_DIVIDER_CLASS_NAME } from "./composerStackedPanelStyles";

interface ComposerStackedPanelProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
  borderless?: boolean;
  detached?: boolean;
}

export function ComposerStackedPanel({
  children,
  className,
  ref,
  borderless: borderlessProp,
  detached: detachedProp,
  ...rest
}: ComposerStackedPanelProps) {
  const borderless = borderlessProp ?? false;
  const detached = detachedProp ?? false;
  return (
    <ComposerStackedHeaderFrame
      ref={ref}
      className={cn(
        COMPOSER_STACKED_PANEL_CHROME_CLASS_NAME,
        detached && "mb-0 w-full rounded-b-[var(--composer-radius)]! border-b",
        borderless && "border-0",
        className,
      )}
      {...rest}
    >
      {children}
    </ComposerStackedHeaderFrame>
  );
}
