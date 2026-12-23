import { createFileRoute } from "@tanstack/react-router";
import { useRemoteSettingsComputerRoute } from "../lib/hosts/settingsComputer";
import { useWorkspaceSessions } from "../lib/hosts/workspaceSessions";
import { t } from "~/i18n";

export const Route = createFileRoute("/_chat/remote")({
  validateSearch: (search: Record<string, unknown>) => ({
    environment: typeof search.environment === "string" ? search.environment : "",
    path: typeof search.path === "string" ? search.path : "/",
  }),
  component: RemoteWorkspaceRoute,
});

function RemoteWorkspaceRoute() {
  const { environment, path } = Route.useSearch();
  const session = useWorkspaceSessions().find(
    (item) => item.host.executionScope.environmentId === environment,
  );
  const redirecting = useRemoteSettingsComputerRoute(path, session?.host);
  // The pane owns its loading/error UI once ready; do not leave an obscured status in the outer accessibility tree.
  if (redirecting || session?.navigation) return null;
  return (
    <div
      className="flex flex-1 items-center justify-center p-6 text-ui text-muted-foreground"
      role="status"
    >
      {session
        ? (session.error ?? t("workspace:openingHostname", { hostName: session.host.hostName }))
        : t("workspace:thisComputerIsNotConnectedOpenSettingsConnections")}
    </div>
  );
}
