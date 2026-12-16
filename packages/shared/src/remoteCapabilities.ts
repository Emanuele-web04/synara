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
  WS_METHODS.secretRequestAnswer,
  // Connector OAuth returns to the execution computer’s loopback browser.
  WS_METHODS.serverConnectMcpConnector,
  WS_METHODS.serverListMcpConnectorProposals,
  WS_METHODS.serverResolveMcpConnectorProposal,
  WS_METHODS.serverGetMcpConnectorSetup,
]);

// A paired phone catches the OAuth redirect on its own loopback and relays it; the host still refuses accepting a stdio connector.
// The controller UI keeps refusing: its browser cannot reach the execution computer's loopback.
const hostAdmittedMethods = new Set<string>([WS_METHODS.serverResolveMcpConnectorProposal]);

export function remoteMethodUnavailable(method: string): boolean {
  return unavailableMethods.has(method);
}

export function remoteHostMethodUnavailable(method: string): boolean {
  return unavailableMethods.has(method) && !hostAdmittedMethods.has(method);
}
