import { createFileRoute } from "@tanstack/react-router";
import CanvasLibraryView from "~/components/canvas/CanvasLibraryView";

export const Route = createFileRoute("/_chat/canvas/")({
  validateSearch: (search: Record<string, unknown>): { type?: "designs" } =>
    search.type === "designs" ? { type: "designs" } : {},
  component: CanvasLibraryRoute,
});

function CanvasLibraryRoute() {
  const { type } = Route.useSearch();
  return <CanvasLibraryView key={type} initialType={type} />;
}
