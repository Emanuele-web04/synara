import { APP_TOOLTIP_SURFACE_CLASS_NAME } from "./chat/composerPickerStyles";

export const SIDEBAR_HOVER_CARD_CONTAINER_PADDING_CLASS_NAME = "p-0.5";

export const SIDEBAR_HOVER_CARD_ROW_PADDING_CLASS_NAME = "px-1.5 py-1";

export const SIDEBAR_HOVER_CARD_ROW_CLASS_NAME = `flex w-full min-w-0 items-center gap-2.5 rounded-md ${SIDEBAR_HOVER_CARD_ROW_PADDING_CLASS_NAME} text-ui-sm leading-none`;

export const SIDEBAR_HOVER_CARD_SURFACE_CLASS_NAME = `${APP_TOOLTIP_SURFACE_CLASS_NAME} w-[16rem]`;

/** In Base UI v1.5 delay/closeDelay live on the trigger, not the root; on the root they are silently ignored. */
export const SIDEBAR_HOVER_CARD_TRIGGER_PROPS = {
  delay: 0,
  closeDelay: 0,
} as const;

/** Negative side offset overlaps the popup with its row so the pointer crosses no gap; z-[100] sits above z-[90], under modals. */
export const SIDEBAR_HOVER_CARD_POPUP_PROPS = {
  side: "right",
  align: "start",
  sideOffset: -2,
  positionerClassName: "z-[100]",
} as const;
