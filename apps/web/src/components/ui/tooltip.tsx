import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

import { cn } from "~/lib/utils";
import {
  APP_TOOLTIP_SURFACE_CLASS_NAME,
  COMPOSER_PICKER_TOOLTIP_SURFACE_CLASS_NAME,
} from "../chat/composerPickerStyles";
import { inPortalContainer } from "./portalContainer";

/** Opens in the trigger's own window (see portalContainer.tsx). */
const TooltipContainedPortal = inPortalContainer(TooltipPrimitive.Portal);

const TooltipCreateHandle = TooltipPrimitive.createHandle;

const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

export type TooltipVariant = "default" | "picker";

const TOOLTIP_SURFACE_BY_VARIANT: Record<TooltipVariant, string> = {
  default: APP_TOOLTIP_SURFACE_CLASS_NAME,
  picker: COMPOSER_PICKER_TOOLTIP_SURFACE_CLASS_NAME,
};

function TooltipTrigger(props: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipPopup({
  className,
  positionerClassName,
  viewportClassName,
  variant: variantProp,
  align: alignProp,
  sideOffset: sideOffsetProp,
  side: sideProp,
  anchor,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  align?: TooltipPrimitive.Positioner.Props["align"];
  side?: TooltipPrimitive.Positioner.Props["side"];
  sideOffset?: TooltipPrimitive.Positioner.Props["sideOffset"];
  anchor?: TooltipPrimitive.Positioner.Props["anchor"];
  variant?: TooltipVariant;
  // Stacking lives on the positioner, so z-index overrides must land there, not on the popup className.
  positionerClassName?: string;
  viewportClassName?: string;
}) {
  const variant = variantProp ?? "default";
  const align = alignProp ?? "center";
  const sideOffset = sideOffsetProp ?? 4;
  const side = sideProp ?? "top";
  return (
    <TooltipContainedPortal>
      <TooltipPrimitive.Positioner
        align={align}
        anchor={anchor}
        className={cn(
          "z-50 h-(--positioner-height) w-(--positioner-width) max-w-(--available-width) transition-[top,left,right,bottom,transform] data-instant:transition-none",
          positionerClassName,
        )}
        data-slot="tooltip-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <TooltipPrimitive.Popup
          className={cn(
            "flex h-(--popup-height,auto) w-(--popup-width,auto) origin-(--transform-origin) text-balance text-ui-sm transition-[width,height,scale,opacity] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 data-instant:duration-0",
            TOOLTIP_SURFACE_BY_VARIANT[variant],
            className,
          )}
          data-slot="tooltip-popup"
          {...props}
        >
          <TooltipPrimitive.Viewport
            className={cn(
              "relative size-full overflow-clip px-(--viewport-inline-padding) py-1 [--viewport-inline-padding:--spacing(2)] data-instant:transition-none **:data-current:data-ending-style:opacity-0 **:data-current:data-starting-style:opacity-0 **:data-previous:data-ending-style:opacity-0 **:data-previous:data-starting-style:opacity-0 **:data-current:w-[calc(var(--popup-width)-2*var(--viewport-inline-padding)-2px)] **:data-previous:w-[calc(var(--popup-width)-2*var(--viewport-inline-padding)-2px)] **:data-previous:truncate **:data-current:opacity-100 **:data-previous:opacity-100 **:data-current:transition-opacity **:data-previous:transition-opacity",
              viewportClassName,
            )}
            data-slot="tooltip-viewport"
          >
            {children}
          </TooltipPrimitive.Viewport>
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipContainedPortal>
  );
}

export { TooltipCreateHandle, TooltipProvider, Tooltip, TooltipTrigger, TooltipPopup };
