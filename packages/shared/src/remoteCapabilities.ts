import { COMPUTER_WS_METHODS, DEVICE_WS_METHODS, WS_METHODS } from "@synara/contracts";

export const REMOTE_NATIVE_UNAVAILABLE =
  "This feature is unavailable for remote workspaces. Return to this computer to use it locally.";

const unavailableMethods = new Set<string>([
  ...Object.values(COMPUTER_WS_METHODS),
  ...Object.values(DEVICE_WS_METHODS),
  WS_METHODS.projectsRunDevServer,
  WS_METHODS.projectsStopDevServer,
  WS_METHODS.projectsListDevServers,
  WS_METHODS.shellOpenInEditor,
  // Connector OAuth returns to the execution computer’s loopback browser.
  WS_METHODS.serverConnectMcpConnector,
  WS_METHODS.serverListMcpConnectorProposals,
  WS_METHODS.serverResolveMcpConnectorProposal,
  WS_METHODS.serverGetMcpConnectorSetup,
]);

// A paired phone resolves connector proposals itself: it catches the OAuth redirect
// on its own loopback and relays it with server.completeMcpConnectorAuthorization,
// and the host still refuses to let it accept a stdio connector. The controller UI
// keeps refusing, since its browser cannot reach the execution computer's loopback.
const hostAdmittedMethods = new Set<string>([WS_METHODS.serverResolveMcpConnectorProposal]);

/** Both the controller UI and the authenticated host enforce this boundary. */
export function remoteMethodUnavailable(method: string): boolean {
  return unavailableMethods.has(method);
}

/** The host's side of {@link remoteMethodUnavailable}, for requests from remote devices. */
export function remoteHostMethodUnavailable(method: string): boolean {
  return unavailableMethods.has(method) && !hostAdmittedMethods.has(method);
}
