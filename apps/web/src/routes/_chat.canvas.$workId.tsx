import { ThreadId } from "@synara/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { CanvasRouteGate } from "~/components/canvas/CanvasProLocked";
import CanvasWorkView from "~/components/canvas/CanvasWorkView";

export const Route = createFileRoute("/_chat/canvas/$workId")({
  validateSearch: (search: Record<string, unknown>) => ({
    page: typeof search.page === "string" ? search.page : undefined,
    chat: typeof search.chat === "string" ? search.chat : undefined,
  }),
  component: CanvasRoute,
});
function CanvasRoute() {
  const { workId } = Route.useParams();
  const { page, chat } = Route.useSearch();
  // A deep link without Synara Pro shows the locked view; the work itself is never read.
  return (
    <CanvasRouteGate>
      <CanvasWorkView
        key={workId}
        workId={workId}
        pageId={page}
        chatThreadId={chat ? ThreadId.makeUnsafe(chat) : undefined}
      />
    </CanvasRouteGate>
  );
}
