import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId, TurnId, type OrchestrationThreadShell } from "@synara/contracts";
import { Effect, Fiber, Option } from "effect";

import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { RUN_CODE_TOOL_NAME } from "./codeModeTool.ts";
import { browserCallControlsInput, makeAgentGatewayMcpTransport } from "./mcpTransport.ts";
import type { AgentGatewayCredentialsShape } from "./Services/AgentGatewayCredentials.ts";
import type {
  AgentGatewayCapability,
  AgentGatewaySessionIdentity,
} from "./Services/AgentGatewaySessionRegistry.ts";
import type { ToolEntry } from "./toolRuntime.ts";

const NOW = "2026-12-12T00:00:00.000Z";

const entry = (
  name: string,
  readOnlyHint: boolean,
  capability: AgentGatewayCapability = "browser:control",
): ToolEntry => ({
  definition: {
    name,
    description: name,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint },
  },
  requiredCapability: capability,
  handler: () => Effect.succeed(okText(`${name} ok`)),
});

const okText = (text: string) => ({ content: [{ type: "text" as const, text }] });

describe("browserCallControlsInput", () => {
  it("keeps every in-app browser call in the input queue, reads included", () => {
    assert.isTrue(browserCallControlsInput("browser_run", entry("browser_run", false)));
    assert.isTrue(browserCallControlsInput("browser_status", entry("browser_status", true)));
  });

  it("leaves read-only Synara Browser operations outside the input queue", () => {
    for (const name of [
      "synara_browser_read",
      "synara_browser_network",
      "synara_browser_screenshot",
    ]) {
      assert.isFalse(browserCallControlsInput(name, entry(name, true)), name);
    }
  });

  it("keeps Synara Browser input actions in the input queue", () => {
    for (const name of [
      "synara_browser_click",
      "synara_browser_type",
      "synara_browser_upload_file",
    ]) {
      assert.isTrue(browserCallControlsInput(name, entry(name, false)), name);
    }
  });

  it("ignores non-browser tools and unknown names", () => {
    assert.isFalse(
      browserCallControlsInput(
        "synara_list_projects",
        entry("synara_list_projects", false, "thread:read"),
      ),
    );
    assert.isFalse(browserCallControlsInput("synara_browser_unknown", undefined));
  });
});

const makeThread = (): OrchestrationThreadShell => ({
  id: ThreadId.makeUnsafe("thread-controls-input"),
  projectId: ProjectId.makeUnsafe("project-controls-input"),
  title: "thread-controls-input",
  modelSelection: {
    provider: "codex",
    model: "gpt-5.6-sol",
  } as OrchestrationThreadShell["modelSelection"],
  runtimeMode: "full-access",
  interactionMode: "default",
  envMode: "local",
  branch: null,
  worktreePath: null,
  associatedWorktreePath: null,
  associatedWorktreeBranch: null,
  associatedWorktreeRef: null,
  createBranchFlowCompleted: false,
  isPinned: false,
  parentThreadId: null,
  subagentAgentId: null,
  subagentNickname: null,
  subagentRole: null,
  forkSourceThreadId: null,
  sidechatSourceThreadId: null,
  lastKnownPr: null,
  latestTurn: {
    turnId: TurnId.makeUnsafe("turn-thread-controls-input"),
    state: "running",
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: null,
    assistantMessageId: null,
  },
  latestUserMessageAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
  handoff: null,
  session: null,
});

/**
 * Only the capability checks that precede the browser predicate can queue a
 * `device:control` tool or a computer-family name, so the ordering has to be
 * observed through the transport's own code-mode call site.
 */
function makeGateTransport(input: {
  readonly tools: ReadonlyArray<ToolEntry>;
  readonly computerToolNames?: ReadonlyArray<string>;
}) {
  const thread = makeThread();
  const identity: AgentGatewaySessionIdentity = {
    sessionKey: "session-controls-input",
    threadId: thread.id,
    provider: "codex",
    issuedAt: Date.parse(NOW),
    capabilities: new Set<AgentGatewayCapability>([
      "thread:read",
      "browser:control",
      "device:control",
      "computer:control",
    ]),
  };
  const credentials = {
    verifySession: (token: string) => (token === "gate-token" ? identity : null),
    bindWriteAuthority: (token: string, turnId: string) =>
      token === "gate-token"
        ? {
            sessionKey: identity.sessionKey,
            threadId: identity.threadId,
            provider: identity.provider,
            turnId,
          }
        : null,
    verifyWriteAuthority: () => true,
    registerInFlightRequest: () => () => undefined,
    cancelInFlightRequests: () => undefined,
  } as unknown as AgentGatewayCredentialsShape;
  const snapshotQuery = {
    getThreadShellById: (threadId: ThreadId) =>
      Effect.succeed(Option.fromNullishOr(String(threadId) === String(thread.id) ? thread : null)),
  } as unknown as ProjectionSnapshotQueryShape;
  const transport = makeAgentGatewayMcpTransport({
    credentials,
    snapshotQuery,
    tools: input.tools,
    instructions: "test",
    agentCodeMode: true,
    requireThreadShell: () => Effect.succeed(thread),
    ...(input.computerToolNames
      ? {
          isComputerToolName: (toolName: string) => input.computerToolNames!.includes(toolName),
          computerControlCapability: "computer:control" as const,
        }
      : {}),
  });
  return (code: string) =>
    transport({
      authorizationHeader: "Bearer gate-token",
      body: {
        jsonrpc: "2.0",
        id: "call-run-code",
        method: "tools/call",
        params: { name: RUN_CODE_TOOL_NAME, arguments: { code } },
      },
    });
}

describe("code-mode input queue order", () => {
  const queuedBehindLead = (input: {
    readonly lead: ToolEntry;
    readonly follower: ToolEntry;
    readonly computerToolNames?: ReadonlyArray<string>;
  }) =>
    Effect.gen(function* () {
      const gate = Promise.withResolvers<void>();
      const leadEntered = Promise.withResolvers<void>();
      let followerEntered = false;
      const gatedLead: ToolEntry = {
        ...input.lead,
        handler: () => {
          leadEntered.resolve();
          return Effect.promise(() => gate.promise).pipe(Effect.map(() => okText("lead ok")));
        },
      };
      const follower: ToolEntry = {
        ...input.follower,
        handler: () => {
          followerEntered = true;
          return Effect.succeed(okText("follower ok"));
        },
      };
      const post = makeGateTransport({
        tools: [gatedLead, follower],
        ...(input.computerToolNames ? { computerToolNames: input.computerToolNames } : {}),
      });
      const running = yield* post(
        [
          `const lead = tools.call("${input.lead.definition.name}", {});`,
          `const follower = tools.call("${input.follower.definition.name}", {});`,
          "await lead;",
          "await follower;",
          'return "done";',
        ].join("\n"),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => leadEntered.promise);
      assert.isFalse(followerEntered);
      gate.resolve();
      yield* Fiber.join(running);
      assert.isTrue(followerEntered);
    });

  it.effect("queues a read-only device:control call behind the previous call", () =>
    queuedBehindLead({
      lead: entry("device_read_state", true, "device:control"),
      follower: entry("device_describe", true, "device:control"),
    }),
  );

  it.effect("queues a computer-family call behind the previous call", () =>
    queuedBehindLead({
      lead: entry("computer_status", true, "computer:control"),
      follower: entry("computer_describe_display", true, "computer:control"),
      computerToolNames: ["computer_status", "computer_describe_display"],
    }),
  );
});
