import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  WsBootstrapRpcGroup,
  WsFeatureRpcGroup,
  WsComputerRpcGroup,
  WsProjectAgentRpcGroup,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
} from "./rpc";
import { COMPUTER_WS_METHODS } from "./computer";
import { ORCHESTRATION_WS_METHODS } from "./orchestration";

import { WS_METHODS } from "./ws";

describe("WS RPC contracts", () => {
  it("exports every hosts namespace RPC", () => {
    // The property is "every declared hosts method has a request schema", not
    // a head count: a hardcoded number only fails later, when someone adds an
    // RPC and edits the number rather than noticing the schema is missing.
    const hostsMethods = Object.values(WS_METHODS).filter((method) => method.startsWith("hosts."));
    expect(hostsMethods.length).toBeGreaterThan(0);
    const missing = hostsMethods.filter((method) => !WsFeatureRpcGroup.requests.has(method));
    expect(missing).toEqual([]);
  });
  it("keeps bootstrap and feature RPCs in separate groups", () => {
    expect(WsBootstrapRpcGroup.requests.has("bootstrap.negotiate")).toBe(true);
    expect(WsFeatureRpcGroup.requests.has("bootstrap.negotiate")).toBe(false);
    expect(
      WsFeatureRpcGroup.requests.has(ORCHESTRATION_WS_METHODS.listProviderDeliveryBlockers),
    ).toBe(true);
    expect(WsFeatureRpcGroup.requests.has(ORCHESTRATION_WS_METHODS.reconcileProviderDelivery)).toBe(
      true,
    );
  });

  it("registers every computer method, including setup", () => {
    for (const method of Object.values(COMPUTER_WS_METHODS)) {
      expect(WsComputerRpcGroup.requests.has(method)).toBe(true);
    }
  });

  it("exports project-agent RPCs in a satellite group", () => {
    expect(WsProjectAgentRpcGroup.requests.has("projectAgent.linkProject")).toBe(true);
    expect(WsProjectAgentRpcGroup.requests.has("projectAgent.unlinkProject")).toBe(true);
    expect(WsProjectAgentRpcGroup.requests.has("projectAgent.getOverview")).toBe(true);
    expect(WsFeatureRpcGroup.requests.has("projectAgent.linkProject")).toBe(false);
    expect(WsFeatureRpcGroup.requests.has("projectAgent.getOverview")).toBe(false);
  });

  it("applies wire defaults and round-trips complete snapshots", () => {
    const shellCodec = Schema.toCodecJson(WsOrchestrationSubscribeShellRpc.successSchema.success);
    const partialShell = {
      kind: "snapshot",
      snapshot: {
        snapshotSequence: 1,
        spaces: [],
        projects: [
          {
            id: "project-1",
            title: "Project",
            workspaceRoot: "/tmp/project",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        threads: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const decoded = Schema.decodeUnknownSync(shellCodec)(partialShell);
    expect(decoded.kind).toBe("snapshot");
    if (decoded.kind === "snapshot") {
      expect(decoded.snapshot.projects[0]?.kind).toBe("project");
      expect(decoded.snapshot.projects[0]?.isPinned).toBe(false);
      expect(decoded.snapshot.projects[0]?.additionalFolders).toEqual([]);
      const encoded = Schema.encodeSync(shellCodec)(decoded);
      expect(Schema.decodeUnknownSync(shellCodec)(encoded)).toEqual(decoded);
    }

    const threadCodec = Schema.toCodecJson(WsOrchestrationSubscribeThreadRpc.successSchema.success);
    expect(() => Schema.decodeUnknownSync(threadCodec)({ kind: "invalid" })).toThrow();
  });

  it("validates nested spaces in shell snapshots", () => {
    const shellCodec = Schema.toCodecJson(WsOrchestrationSubscribeShellRpc.successSchema.success);
    expect(() =>
      Schema.decodeUnknownSync(shellCodec)({
        kind: "snapshot",
        snapshot: {
          snapshotSequence: 1,
          spaces: [{}],
          projects: [],
          threads: [],
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    ).toThrow();
  });

  it("normalizes legacy model selections in snapshots", () => {
    const shellCodec = Schema.toCodecJson(WsOrchestrationSubscribeShellRpc.successSchema.success);
    const decoded = Schema.decodeUnknownSync(shellCodec)({
      kind: "snapshot",
      snapshot: {
        snapshotSequence: 1,
        spaces: [],
        projects: [
          {
            id: "project-1",
            kind: "project",
            title: "Project",
            workspaceRoot: "/tmp/project",
            defaultModelSelection: { provider: "kilo", instanceId: "opencode", model: "m" },
            scripts: [],
            isPinned: false,
            spaceId: null,
            additionalFolders: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        threads: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(
      decoded.kind === "snapshot" && decoded.snapshot.projects[0]?.defaultModelSelection,
    ).toEqual(expect.objectContaining({ provider: "opencode" }));
  });

  it("rejects malformed live items during encoding", () => {
    const shellCodec = Schema.toCodecJson(WsOrchestrationSubscribeShellRpc.successSchema.success);
    const threadCodec = Schema.toCodecJson(WsOrchestrationSubscribeThreadRpc.successSchema.success);
    // A malformed live item must fail on the server instead of reaching clients as-is.
    expect(() => Schema.encodeSync(shellCodec)({ kind: "bogus" } as never)).toThrow();
    expect(() => Schema.encodeSync(threadCodec)({ kind: "event", event: {} } as never)).toThrow();
  });
});
