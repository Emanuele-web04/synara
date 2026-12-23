import { isPinnedSiteId, PINNED_SITES } from "@synara/shared/browserSession";
import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { useAppSettings } from "~/appSettings";
import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "~/components/RouteSurface";
import { LazyBrowserPanel } from "~/components/chat/ChatThreadSurfacePrimitives";
import { pinnedSitesAvailable } from "~/pinnedSites";

export const Route = createFileRoute("/_chat/sites/$siteId")({
  component: PinnedSitePage,
});

function PinnedSitePage() {
  const { siteId } = Route.useParams();
  const { settings } = useAppSettings();
  const navigate = useNavigate();
  const [controlsSlot, setControlsSlot] = useState<HTMLDivElement | null>(null);
  if (!settings.pinnedSites || !pinnedSitesAvailable() || !isPinnedSiteId(siteId)) {
    return <Navigate to="/" replace />;
  }
  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader>
          <h1 className="truncate text-ui font-medium">{PINNED_SITES[siteId].name}</h1>
          <div ref={setControlsSlot} className="ms-auto flex [-webkit-app-region:no-drag]" />
        </RouteSurfaceHeader>
        <div className="min-h-0 flex-1" data-native-browser-surface="true">
          <Suspense>
            <LazyBrowserPanel
              key={siteId}
              mode="sidebar"
              siteId={siteId}
              controlsSlot={controlsSlot}
              onClosePanel={() => void navigate({ to: "/" })}
            />
          </Suspense>
        </div>
      </RouteSurface>
    </RouteInsetSurface>
  );
}
