// FILE: ComposerStopButton.tsx
// Purpose: The composer's Stop: the prominent filled circle with a small square in the
//          composer footer (stop generation); `render` lets a caller draw it inside its own button.
// Layer: Chat composer UI
// Exports: ComposerStopButton

import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { COMPOSER_ACTION_CIRCLE_CLASS_NAME } from "./composerPickerStyles";

export function ComposerStopButton({
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size" | "children">) {
  return (
    <Button
      type="button"
      variant="prominent"
      size="icon-xs"
      className={cn(COMPOSER_ACTION_CIRCLE_CLASS_NAME, className)}
      {...props}
    >
      <span aria-hidden="true" className="block size-2 rounded-[1px] bg-current" />
    </Button>
  );
}
