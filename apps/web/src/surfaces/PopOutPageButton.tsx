// FILE: PopOutPageButton.tsx
// Purpose: The page header's Pop out button: shows the page the main window is on (a chat,
//          Mates on one mate, Inbox, Tasks, a project) in a window of its own. Hidden when the
//          setting is off, the page can't be popped out, or it already is the popped window.
// Layer: Web UI component
// Exports: PopOutPageButton, useInsideSurface

import { useLocation } from "@tanstack/react-router";
import { useContext, useMemo } from "react";

import { useAppSettings } from "~/appSettings";
import { IconButton } from "~/components/ui/icon-button";
import { useTranslation } from "~/i18n";
import { HostWindowContext } from "~/lib/hostWindow";
import { ArrowUpRightIcon } from "~/lib/icons";

import { popOutSurface } from "./surfaceStore";
import { surfaceContentForLocation } from "./surfaces.logic";

/** True inside a surface's window, where main-window chrome (sidebar toggles, Pop out) has no
 *  place. */
export function useInsideSurface(): boolean {
  return useContext(HostWindowContext) !== null;
}

export function PopOutPageButton() {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const pathname = useLocation({ select: (location) => location.pathname });
  const search = useLocation({ select: (location) => location.searchStr });
  const insideSurface = useInsideSurface();
  const content = useMemo(() => surfaceContentForLocation(pathname, search), [pathname, search]);
  if (!settings.popOutWindows || !window.desktopBridge?.surfaces || insideSurface || !content) {
    return null;
  }
  return (
    <IconButton
      variant="ghost"
      size="icon-xs"
      label={t("common:surface_popOutPage")}
      title={t("common:surface_popOutPage")}
      className="shrink-0 text-muted-foreground hover:text-foreground"
      onClick={() => popOutSurface(content)}
    >
      <ArrowUpRightIcon className="size-4" />
    </IconButton>
  );
}
