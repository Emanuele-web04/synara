import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventId, ThreadId, TurnId, type OrchestrationThreadActivity } from "@synara/contracts";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactAccess, handleArtifactRequest } from "../artifacts";
import { readInlineVisual } from "../inlineVisualStore";
import { registerProEntitlement } from "../proEntitlementRegistry";
import { makeArtifactTools } from "./artifactTools";
import type { McpToolCallResult } from "./protocol";
import { GatewayToolError, type ToolContext } from "./toolRuntime";

const threadId = ThreadId.makeUnsafe("artifact-chat");
let attachmentsDir: string;
let pro: boolean;
let userId: string;
beforeEach(async () => {
  attachmentsDir = await mkdtemp(path.join(tmpdir(), "artifact-tools-"));
  pro = true;
  userId = "creator";
  registerProEntitlement({
    current: () => ({ pro, reason: pro ? "pro" : "not-subscribed", validUntil: null }),
    identity: () => ({ userId, apiIssuer: "https://example.test", organizationId: null }),
    refresh: async () => {},
    observe: () => {},
    signedOut: () => {},
  });
});
afterEach(async () => {
  registerProEntitlement(undefined);
  await rm(attachmentsDir, { recursive: true, force: true });
});

function resultText(result: McpToolCallResult) {
  const block = result.content[0];
  if (block?.type !== "text") throw new Error("Missing tool result");
  return block.text;
}

function fixture() {
  const activities: OrchestrationThreadActivity[] = [];
  const [read, write] = makeArtifactTools({
    attachmentsDir,
    activities: () => Effect.succeed(activities),
    appendVisualActivity: ({ digest, turnId, payload }) =>
      Effect.sync(() => {
        activities.push({
          id: EventId.makeUnsafe(digest),
          kind: "visual.shown",
          turnId: TurnId.makeUnsafe(turnId),
          createdAt: new Date().toISOString(),
          tone: "info",
          summary: payload.title,
          payload: JSON.parse(JSON.stringify(payload)),
        });
      }),
  });
  const context: ToolContext = {
    principal: {
      kind: "provider-session",
      sessionKey: "session",
      threadId,
      provider: "codex",
      turnId: "turn",
    },
    callerThreadId: threadId,
    callerThreadLabel: null,
    callerSessionKey: "session",
    callerProvider: "codex",
    callerCapabilities: new Set(["thread:read", "thread:write"]),
    callerTurnId: "turn",
    jsonRpcRequestId: 1,
    assertCallerTurnActive: () => Effect.void,
  };
  const draft = { title: "Report", language: "html", source: "<button>First</button>" };
  const save = (args: Record<string, unknown> = draft) =>
    Effect.runPromise(write!.handler(args, context));
  const create = async () => {
    const result = await save();
    expect(result.isError).not.toBe(true);
    const { artifactId, revision } = JSON.parse(resultText(result)) as {
      artifactId: string;
      revision: string;
    };
    return { artifactId, revision };
  };
  return { activities, context, save, create, draft, read: read!, write: write! };
}

describe("private artifact revisions", () => {
  it("deduplicates retries, revises by ID, rejects stale edits and publishes only the chosen revision", async () => {
    const f = fixture();
    const first = await f.create();
    expect(await f.create()).toEqual(first);
    expect(f.activities).toHaveLength(1);
    expect(
      await readInlineVisual({ attachmentsDir, threadId, visualId: first.revision }),
    ).toBeNull();
    const edit = { ...first, ...f.draft, source: "<button>Second</button>" };
    expect((await f.save(edit)).isError).not.toBe(true);
    expect((await f.save({ ...edit, source: "stale" })).isError).toBe(true);
    const read = await Effect.runPromise(
      f.read.handler({ artifactId: first.artifactId }, f.context),
    );
    expect(JSON.parse(resultText(read))).toMatchObject({ source: edit.source });
    const account = { artifactShare: vi.fn(async () => ({ publication: null })) };
    const input = { ...first, threadId };
    expect(
      (await handleArtifactRequest({ ...input, action: "preview" }, attachmentsDir, account)).html,
    ).toBe(f.draft.source);
    expect(account.artifactShare).not.toHaveBeenCalled();
    await handleArtifactRequest({ ...input, action: "publish" }, attachmentsDir, account);
    expect(account.artifactShare).toHaveBeenCalledExactlyOnceWith(
      {
        action: "publish",
        artifactId: first.artifactId,
        snapshot: {
          title: "Report",
          revision: first.revision,
          html: f.draft.source,
        },
      },
      { userId: "creator", apiIssuer: "https://example.test", organizationId: null },
    );
  });
  it("invalidates the preview scope on account switches and entitlement changes", () => {
    const initial = artifactAccess();
    expect(initial.access).toBe("granted");
    expect(artifactAccess()).toEqual(initial);
    userId = "other";
    const second = artifactAccess();
    expect(second.scope).not.toBe(initial.scope);
    pro = false;
    expect(artifactAccess().access).toBe("locked");
    pro = true;
    expect(artifactAccess().scope).not.toBe(second.scope);
  });

  it("denies missing Alto, switching accounts, cross-thread reads and stopped turns", async () => {
    const f = fixture();
    const target = { ...(await f.create()), threadId, action: "preview" as const };
    const account = { artifactShare: vi.fn() };
    pro = false;
    expect(f.read.unavailable?.()?.code).toBe("pro_required");
    expect(f.write.unavailable?.()?.code).toBe("pro_required");
    await expect(handleArtifactRequest(target, attachmentsDir, account)).rejects.toMatchObject({
      code: "PRO_REQUIRED",
    });
    pro = true;
    userId = "someone else";
    await expect(handleArtifactRequest(target, attachmentsDir, account)).rejects.toThrow();
    userId = "creator";
    await expect(
      handleArtifactRequest(
        { ...target, threadId: ThreadId.makeUnsafe("other") },
        attachmentsDir,
        account,
      ),
    ).rejects.toThrow();
    const stopped = await Effect.runPromise(
      f.write.handler(
        { ...f.draft, title: "Stopped" },
        {
          ...f.context,
          assertCallerTurnActive: () => Effect.fail(new GatewayToolError("stopped", "Stopped")),
        },
      ),
    );
    expect(stopped.isError).toBe(true);
    expect(f.activities).toHaveLength(1);
  });
  it("transpiles a self-contained React page without running submitted code on the server", async () => {
    const f = fixture();
    const result = await f.save({
      title: "Count",
      language: "jsx",
      source:
        "function App(){const [count,set]=React.useState(0);return <button onClick={()=>set(count+1)}>{count}</button>}",
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    const target = JSON.parse(resultText(result));
    const { html } = await handleArtifactRequest(
      { ...target, threadId, action: "preview" },
      attachmentsDir,
      { artifactShare: vi.fn() },
    );
    expect(html).toContain("React.createElement");
    expect(html).not.toContain("<script src=");
    expect(
      (
        await f.save({
          title: "Broken",
          language: "jsx",
          source: "function App(){ return <button>",
        })
      ).isError,
    ).toBe(true);
    expect(f.activities).toHaveLength(1);
  });
});
