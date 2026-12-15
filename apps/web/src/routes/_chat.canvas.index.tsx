import { createFileRoute } from "@tanstack/react-router";
import CanvasLibraryView from "~/components/canvas/CanvasLibraryView";
import { CanvasRouteGate } from "~/components/canvas/CanvasProLocked";

export const Route = createFileRoute("/_chat/canvas/")({
  component: CanvasLibraryRoute,
});

function CanvasLibraryRoute() {
  return (
    <CanvasRouteGate>
      <CanvasLibraryView />
    </CanvasRouteGate>
  );
}
