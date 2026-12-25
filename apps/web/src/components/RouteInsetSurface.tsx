import { type ComponentProps } from "react";

import {
  CHAT_BACKGROUND_CLASS_NAME,
  CHAT_CONTENT_CARD_FRAME_CLASS_NAME,
  CHAT_ROUTE_INSET_SHELL_CLASS_NAME,
} from "./chat/composerPickerStyles";
import { ContentCardBody } from "./ContentCard";
import { SidebarInset } from "./ui/sidebar";

const CARD_SURFACE_ROUTE_INSET_CLASS_NAME = "h-dvh min-h-0 overscroll-y-none text-foreground";

export function RouteInsetSurface({
  className,
  surfaceClassName,
  children,
  ...props
}: ComponentProps<typeof SidebarInset>) {
  if (surfaceClassName === undefined) {
    return (
      <SidebarInset
        className={className ?? CARD_SURFACE_ROUTE_INSET_CLASS_NAME}
        surfaceClassName={CHAT_CONTENT_CARD_FRAME_CLASS_NAME}
        {...props}
      >
        <ContentCardBody className={`${CHAT_BACKGROUND_CLASS_NAME} flex-col`}>
          {children}
        </ContentCardBody>
      </SidebarInset>
    );
  }
  return (
    <SidebarInset
      className={className ?? CHAT_ROUTE_INSET_SHELL_CLASS_NAME}
      surfaceClassName={surfaceClassName}
      {...props}
    >
      {children}
    </SidebarInset>
  );
}
