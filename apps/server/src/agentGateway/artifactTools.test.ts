import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventId, ThreadId, TurnId, type OrchestrationThreadActivity } from "@synara/contracts";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactAccess, artifactOwner, handleArtifactRequest } from "../artifacts";
import {
  artifactDeviceAllowed,
  artifactDeviceForSession,
  bindArtifactDevice,
  CurrentArtifactDevice,
} from "../artifactSessions";
import { inlineVisualFilePath, readInlineVisual } from "../inlineVisualStore";
import { registerProEntitlement } from "../proEntitlementRegistry";
import { makeArtifactTools, convertLocalWebsite } from "./artifactTools";
import { makeAgentGatewayInlineVisualTools } from "./inlineVisualTools";
import type { VisualInputs } from "./visualInputs";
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
  const inputs: VisualInputs = {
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
  };
  const [read, write, localRead] = makeArtifactTools(inputs);
  const [show] = makeAgentGatewayInlineVisualTools(inputs);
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
  const website = async (website = "local") => {
    const result = await Effect.runPromise(
      show!.handler({ title: draft.title, html: draft.source, website }, context),
    );
    expect(result.isError).not.toBe(true);
    const { visualId } = JSON.parse(resultText(result)) as { visualId: string };
    return {
      threadId,
      artifactId: visualId.slice(4),
      revision: visualId,
      action: "convert" as const,
    };
  };
  return {
    inputs,
    getActivities: async () => activities,
    website,
    localRead: localRead!,
    activities,
    context,
    save,
    create,
    draft,
    read: read!,
    write: write!,
  };
}

describe("private artifact revisions", () => {
  it("binds artifact permissions to the verified device, account and current scope", async () => {
    const allowed = (scope: string, grant?: () => boolean) =>
      Effect.runPromise(
        artifactDeviceAllowed(scope).pipe(Effect.provideService(CurrentArtifactDevice, grant)),
      );
    const scope = artifactAccess().scope;
    expect(await allowed(scope)).toBe(false);
    bindArtifactDevice("unrelated", "other")();
    expect(artifactDeviceForSession("unrelated")).toBeUndefined();
    const revoke = bindArtifactDevice("verified", userId);
    const grant = artifactDeviceForSession("verified");
    try {
      expect(await allowed(scope, grant)).toBe(true);
      expect(await allowed("stale", grant)).toBe(false);
      userId = "other";
      expect(await allowed(artifactAccess().scope, grant)).toBe(false);
      userId = "creator";
      expect(await allowed(scope, grant)).toBe(false);
    } finally {
      revoke();
    }
    expect(await allowed(artifactAccess().scope, grant)).toBe(false);
  });
  it("keeps local websites free, preserves the original and requires Alto for an explicit conversion", async () => {
    const f = fixture();
    pro = false;
    const request = await f.website("share");
    expect(f.activities[0]?.payload).toMatchObject({ format: "website", shareRequested: true });
    const read = await Effect.runPromise(
      f.localRead.handler({ visualId: request.revision }, f.context),
    );
    expect(JSON.parse(resultText(read)).html).toBe(f.draft.source);
    const convert = () => Effect.runPromise(convertLocalWebsite(f.inputs, request));
    await expect(convert()).rejects.toThrow();
    expect(f.activities).toHaveLength(1);
    pro = true;
    await expect(
      Effect.runPromise(convertLocalWebsite(f.inputs, { ...request, artifactId: "f".repeat(32) })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        convertLocalWebsite(f.inputs, { ...request, threadId: ThreadId.makeUnsafe("elsewhere") }),
      ),
    ).rejects.toThrow();
    const result = await convert();
    await expect(convert()).resolves.toEqual(result);
    expect(f.activities).toHaveLength(2);
    expect(f.activities[1]?.payload).toMatchObject({
      format: "artifact",
      converted: true,
      visualId: result.revision,
      artifactId: request.artifactId,
    });
    expect(await readInlineVisual({ attachmentsDir, threadId, visualId: request.revision })).toBe(
      f.draft.source,
    );
    const draft = await Effect.runPromise(
      f.read.handler({ artifactId: request.artifactId }, f.context),
    );
    expect(JSON.parse(resultText(draft)).source).toBe(f.draft.source);
  });
  it("converts a local page by chat request and only lets its creator keep a copy after expiry", async () => {
    const f = fixture();
    const local = await f.website();
    const result = await f.save({ localVisualId: local.revision });
    expect(result.isError).not.toBe(true);
    const target = { ...JSON.parse(resultText(result)), threadId };
    const account = { artifactShare: vi.fn() };
    pro = false;
    const copy = () =>
      handleArtifactRequest(
        { ...target, action: "export" },
        attachmentsDir,
        account,
        f.getActivities,
      );
    expect((await copy()).html).toBe(f.draft.source);
    await expect(
      handleArtifactRequest(
        { ...target, action: "publish", expectedPublicationUrl: null },
        attachmentsDir,
        account,
        f.getActivities,
      ),
    ).rejects.toThrow();
    userId = "someone else";
    await expect(copy()).rejects.toThrow();
    expect(account.artifactShare).not.toHaveBeenCalled();
  });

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
      (
        await handleArtifactRequest(
          { ...input, action: "preview" },
          attachmentsDir,
          account,
          f.getActivities,
        )
      ).html,
    ).toBe(f.draft.source);
    expect(account.artifactShare).not.toHaveBeenCalled();
    await handleArtifactRequest(
      { ...input, action: "publish", expectedPublicationUrl: null },
      attachmentsDir,
      account,
      f.getActivities,
    );
    expect(account.artifactShare).toHaveBeenCalledExactlyOnceWith(
      {
        action: "publish",
        artifactId: first.artifactId,
        snapshot: {
          title: "Report",
          revision: first.revision,
          html: f.draft.source,
          expectedPublicationUrl: null,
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
    await expect(
      handleArtifactRequest(target, attachmentsDir, account, f.getActivities),
    ).rejects.toMatchObject({
      code: "PRO_REQUIRED",
    });
    pro = true;
    userId = "someone else";
    await expect(
      handleArtifactRequest(target, attachmentsDir, account, f.getActivities),
    ).rejects.toThrow();
    userId = "creator";
    await expect(
      handleArtifactRequest(
        { ...target, threadId: ThreadId.makeUnsafe("other") },
        attachmentsDir,
        account,
        f.getActivities,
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
  it("keeps local websites and private conversions separate across accounts", async () => {
    const f = fixture();
    const local = await f.website();
    const original = await Effect.runPromise(convertLocalWebsite(f.inputs, local));
    expect(f.activities.at(-1)?.summary).not.toContain(f.draft.title);
    expect(f.activities.at(-1)?.payload).toMatchObject({ title: "Artifact" });

    userId = "second";
    const list = () => Effect.runPromise(f.read.handler({}, f.context));
    expect(JSON.parse(resultText(await list()))).toEqual({ artifacts: [] });
    const copied = await Effect.runPromise(convertLocalWebsite(f.inputs, local));
    expect(copied.revision).not.toBe(original.revision);
    expect(JSON.parse(resultText(await list()))).toEqual({
      artifacts: [
        { artifactId: local.artifactId, revision: copied.revision, title: f.draft.title },
      ],
    });

    userId = "creator";
    expect(JSON.parse(resultText(await list()))).toEqual({
      artifacts: [
        { artifactId: local.artifactId, revision: original.revision, title: f.draft.title },
      ],
    });
  });
  it("rejects changed draft bytes even when the file still decodes", async () => {
    const f = fixture();
    const { artifactId, revision } = await f.create();
    const file = inlineVisualFilePath({
      attachmentsDir,
      threadId,
      visualId: revision,
      artifactOwner: artifactOwner()!,
    });
    if (!file) throw new Error("Missing draft path");
    await writeFile(file, JSON.stringify({ ...f.draft, artifactId, source: "<h1>Changed</h1>" }));
    const account = { artifactShare: vi.fn() };
    await expect(
      handleArtifactRequest(
        { artifactId, revision, threadId, action: "publish", expectedPublicationUrl: null },
        attachmentsDir,
        account,
        f.getActivities,
      ),
    ).rejects.toThrow("Artifact revision unavailable");
    expect(account.artifactShare).not.toHaveBeenCalled();
  });

  it("keeps discoverable drafts in the list when one file is missing", async () => {
    const f = fixture();
    const missing = await f.create();
    const intact = await f.save({ ...f.draft, title: "Intact" });
    expect(intact.isError).not.toBe(true);
    const file = inlineVisualFilePath({
      attachmentsDir,
      threadId,
      visualId: missing.revision,
      artifactOwner: artifactOwner()!,
    });
    if (!file) throw new Error("Missing draft path");
    await rm(file);
    const listed = await Effect.runPromise(f.read.handler({}, f.context));
    expect(
      JSON.parse(resultText(listed)).artifacts.map((item: { title: string }) => item.title),
    ).toEqual(["Intact"]);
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
      f.getActivities,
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
