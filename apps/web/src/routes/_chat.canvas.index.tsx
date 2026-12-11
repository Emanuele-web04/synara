import { createFileRoute } from "@tanstack/react-router";
import CanvasLibraryView from "~/components/canvas/CanvasLibraryView";
import { CanvasRouteGate } from "~/components/canvas/CanvasProLocked";

export const Route = createFileRoute("/_chat/canvas/")({
  component: CanvasLibraryRoute,
});

/** Without Synara Pro the library is not mounted: the host refuses it, so it shows locked. */
function CanvasLibraryRoute() {
  return (
    <CanvasRouteGate>
      <CanvasLibraryView />
    </CanvasRouteGate>
  );
}
