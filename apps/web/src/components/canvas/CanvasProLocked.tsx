// FILE: CanvasProLocked.tsx
// Purpose: What every canvas entry point shows while the host refuses the canvas without
//          Synara Pro: a short explanation and Upgrade to Pro (Settings › Profile, where the
//          Subscription panel lives). No canvas data is read; it reappears once Pro is back.
// Layer: Canvas UI
// Exports: CanvasProLockedState, CanvasRouteGate, CanvasDockPaneLocked

import type { ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { CanvasIcon } from "~/lib/icons";
import { useRightDockStore } from "~/rightDockStore";
import { DockPaneHeader } from "../chat/DockPaneHeader";
import { PanelStateMessage } from "../chat/PanelStateMessage";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "../RouteSurface";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { useDesignCanvasAccess } from "./designCanvasAccess";

/** The explanation and the way to Settings › Profile › Subscription. */
export function CanvasProLockedState() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Empty data-canvas-pro-locked="">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CanvasIcon />
        </EmptyMedia>
        <EmptyTitle className="text-ui-lg">{t("workspace:canvasProLockedTitle")}</EmptyTitle>
        <EmptyDescription>{t("workspace:canvasProLockedDescription")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          size="sm"
          onClick={() => void navigate({ to: "/settings", search: { section: "profile" } })}
        >
          {t("workspace:canvasUpgradeToPro")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/**
 * The `/canvas` routes: the library or a work only while the host serves the canvas; the
 * locked view (with the computer picker, to reach a host that has Pro) otherwise. Nothing
 * canvas-related mounts, and no canvas RPC runs, until access is granted.
 */
export function CanvasRouteGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const access = useDesignCanvasAccess();
  if (access === "granted") return children;
  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader>
          <div className="no-drag flex min-w-0 flex-1 items-center gap-2">
            <CanvasIcon className="size-5 shrink-0" />
            <h1 className="text-ui-lg font-medium">{t("workspace:canvasTitle")}</h1>
            <WorkspaceSurfaceComputerPicker path="/canvas" />
          </div>
        </RouteSurfaceHeader>
        {access === "locked" ? (
          <CanvasProLockedState />
        ) : (
          <p className="m-auto p-6 text-center text-ui text-muted-foreground" role="status">
            {t("workspace:designLoading")}
          </p>
        )}
      </RouteSurface>
    </RouteInsetSurface>
  );
}

/** A chat's canvas pane while the host refuses the canvas: the same locked view, closable. */
export function CanvasDockPaneLocked({
  hostThreadId,
  paneId,
  pending,
}: {
  hostThreadId: ThreadId;
  paneId: string;
  /** The host's access is not known yet. */
  pending: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DockPaneHeader
        title={t("workspace:canvasTitle")}
        onClose={() => useRightDockStore.getState().closePane(hostThreadId, paneId)}
      />
      {pending ? (
        <PanelStateMessage>{t("workspace:designLoading")}</PanelStateMessage>
      ) : (
        <CanvasProLockedState />
      )}
    </div>
  );
}
