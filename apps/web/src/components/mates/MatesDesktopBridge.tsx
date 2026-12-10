// FILE: MatesDesktopBridge.tsx
// Purpose: SynMate's ties to the window and the desktop app (Beta): the app menu's SynMate items
//          (Open Mates, New Mate…, Stop All Mates…), the Dock badge's count of mates waiting for
//          the user, and the memory of the Mates page for the next launch. It renders SynMate's
//          confirmation (Stop all, Remove) for the whole window, wherever it was asked.
// Layer: SynMate runtime (mounted once at the app root while SynMate is on)
// Exports: MatesDesktopBridge

import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

import { askToStopAllMates } from "~/mates/matesActions";
import { rememberMatesRoute } from "~/mates/matesRouteMemory";
import { matesNeedsYouCount } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

import { useMateEditor } from "./editor/mateEditorStore";
import { MatesConfirmDialog } from "./MatesConfirmDialog";

export function MatesDesktopBridge() {
  const navigate = useNavigate();
  const needsYou = useMatesStore((store) => matesNeedsYouCount(store.data));
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const pageMate = useRouterState({
    select: (state) =>
      state.location.pathname === "/mates"
        ? (state.location.search as { readonly mate?: string }).mate
        : undefined,
  });

  useEffect(() => {
    rememberMatesRoute(pathname, pageMate);
  }, [pageMate, pathname]);

  // Mates that need the user join the Dock badge (the desktop adds them to unread notifications).
  useEffect(() => {
    window.desktopBridge?.setAttentionBadgeCount?.(needsYou);
  }, [needsYou]);

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") return;
    const openPage = () => {
      // Already there: keep the mate that is open.
      if (pathname === "/mates") return;
      void navigate({ to: "/mates", search: {} });
    };
    const unsubscribe = onMenuAction((action) => {
      switch (action) {
        case "mates-open":
          openPage();
          return;
        case "mates-new-mate":
          useMateEditor.getState().openCreate();
          openPage();
          return;
        case "mates-stop-all":
          askToStopAllMates();
          return;
        default:
          return;
      }
    });
    return () => unsubscribe?.();
  }, [navigate, pathname]);

  return <MatesConfirmDialog />;
}
