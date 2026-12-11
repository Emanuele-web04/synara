import { WS_METHODS } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { remoteHostMethodUnavailable, remoteMethodUnavailable } from "./remoteCapabilities";

describe("remote connector boundary", () => {
  it("lets the host accept proposal resolution from a paired phone while the controller UI refuses it", () => {
    expect(remoteMethodUnavailable(WS_METHODS.serverResolveMcpConnectorProposal)).toBe(true);
    expect(remoteHostMethodUnavailable(WS_METHODS.serverResolveMcpConnectorProposal)).toBe(false);
  });

  it("keeps connector management that opens a sign-in on the host", () => {
    for (const method of [
      WS_METHODS.serverConnectMcpConnector,
      WS_METHODS.serverListMcpConnectorProposals,
      WS_METHODS.serverGetMcpConnectorSetup,
    ]) {
      expect(remoteHostMethodUnavailable(method)).toBe(true);
    }
  });
});
