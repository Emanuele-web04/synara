// Runs the cross-computer handoff through two built runtimes and a real paired stream.
// The provider fixture records only a context check and the directory it actually received.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  WS_METHODS,
  ThreadId,
  RemoteThreadHandoffInput,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationShellSnapshot,
  type OrchestrationThreadDetailSnapshot,
} from "@synara/contracts";
import { expect } from "vitest";
import { requestLocalThreadHandoff } from "../../../server/src/remotePairing/cli";
import { Schema } from "effect";
import type { workspaceRpc } from "./rpc";

type WorkspaceRpc = Awaited<ReturnType<typeof workspaceRpc>>;
const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)("git", [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "user.name=Handoff fixture",
    "-c",
    "user.email=handoff@example.invalid",
    "-C",
    cwd,
    ...args,
  ]);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Related checkouts deliberately diverge after a shared commit. The seeded
// workspace spans multiple chunks and exercises separate index/worktree state.
async function seedRepositories(controllerDir: string, hostDir: string) {
  const source = path.join(controllerDir, "handoff-repository");
  const destination = path.join(hostDir, "handoff-repository");
  const relativeDirectory = "packages/demo";
  await fs.mkdir(path.join(source, relativeDirectory), { recursive: true });
  await git(source, "init", "--initial-branch", "handoff-fixture");
  await Promise.all([
    fs.writeFile(path.join(source, ".gitignore"), "*.secret\n"),
    fs.writeFile(path.join(source, relativeDirectory, "mixed.txt"), "base\n"),
    fs.writeFile(path.join(source, "staged-delete.txt"), "base\n"),
    fs.writeFile(path.join(source, "unstaged-delete.txt"), "base\n"),
  ]);
  await git(source, "add", ".");
  await git(source, "commit", "-m", "Shared baseline");
  await git(hostDir, "clone", "--local", "--quiet", source, destination);
  // Divergent committed content and untracked data on the destination must stay in its primary checkout.
  await fs.writeFile(path.join(destination, "destination-commit.txt"), "destination work\n");
  await git(destination, "add", "destination-commit.txt");
  await git(destination, "commit", "-m", "Destination-only commit");
  await fs.writeFile(path.join(destination, "destination-dirty.txt"), "destination draft\n");
  await fs.writeFile(path.join(source, "commit-only.txt"), "source unpushed commit\n");
  await git(source, "add", "commit-only.txt");
  await git(source, "commit", "-m", "Unpushed source commit");
  const mixed = path.join(relativeDirectory, "mixed.txt");
  await fs.writeFile(path.join(source, mixed), "staged\n");
  await git(source, "add", mixed);
  await git(source, "rm", "staged-delete.txt");
  await fs.writeFile(path.join(source, mixed), "unstaged\n");
  await fs.rm(path.join(source, "unstaged-delete.txt"));
  await fs.writeFile(path.join(source, "run-me.sh"), "#!/bin/sh\n", { mode: 0o755 });
  await fs.writeFile(path.join(source, "ignored.secret"), "must remain on source\n");
  const binary = randomBytes(1_250_000);
  await fs.writeFile(path.join(source, "untracked.bin"), binary);
  const readHead = async (cwd: string) => (await git(cwd, "rev-parse", "HEAD")).stdout.trim();
  const readStatus = async (cwd: string) => (await git(cwd, "status", "--porcelain=v1")).stdout;
  const sourceHead = await readHead(source);
  const sourceStatus = await readStatus(source);
  const destinationHead = await readHead(destination);
  const destinationStatus = await readStatus(destination);

  const assertRestored = async (worktree: string) => {
    expect(await readHead(worktree)).toBe(sourceHead);
    expect(await readStatus(worktree)).toBe(sourceStatus);
    expect(await fs.readFile(path.join(worktree, "commit-only.txt"), "utf8")).toBe(
      "source unpushed commit\n",
    );
    expect(await fs.readFile(path.join(worktree, mixed), "utf8")).toBe("unstaged\n");
    expect((await git(worktree, "show", ":packages/demo/mixed.txt")).stdout).toBe("staged\n");
    expect(sha256(await fs.readFile(path.join(worktree, "untracked.bin")))).toBe(sha256(binary));
    if (process.platform !== "win32")
      expect((await fs.stat(path.join(worktree, "run-me.sh"))).mode & 0o111).not.toBe(0);
    for (const absent of [
      "staged-delete.txt",
      "unstaged-delete.txt",
      "ignored.secret",
      "destination-commit.txt",
      "destination-dirty.txt",
    ])
      await expect(fs.stat(path.join(worktree, absent))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readHead(source)).toBe(sourceHead);
    expect(await readStatus(source)).toBe(sourceStatus);
    expect(await fs.readFile(path.join(source, "ignored.secret"), "utf8")).toBe(
      "must remain on source\n",
    );
    expect(await readHead(destination)).toBe(destinationHead);
    expect(await readStatus(destination)).toBe(destinationStatus);
  };
  return { source, destination, relativeDirectory, assertRestored, binaryBytes: binary.byteLength };
}

export async function verifyRemoteThreadHandoff(input: {
  readonly local: WorkspaceRpc;
  readonly remote: WorkspaceRpc;
  readonly controllerDir: string;
  readonly hostDir: string;
  readonly openDestination: () => Promise<void>;
  readonly sendContinuation: (prompt: string) => Promise<void>;
  readonly handoffThroughMenu: () => Promise<string>;
}) {
  const { local, remote } = input;
  const repositories = await seedRepositories(input.controllerDir, input.hostDir);
  const projectId = randomUUID();
  const modelSelection = { provider: "codex", model: "gpt-6-astra" };
  await Promise.all(
    [
      { rpc: local, root: repositories.source, title: "Handoff source checkout" },
      { rpc: remote, root: repositories.destination, title: "Handoff destination checkout" },
    ].map(({ rpc, root, title }) =>
      rpc.request("orchestration.dispatchCommand", {
        type: "project.create",
        commandId: randomUUID(),
        projectId,
        title,
        workspaceRoot: root,
        defaultModelSelection: modelSelection,
        createdAt: new Date().toISOString(),
      }),
    ),
  );
  const [controller, host] = await Promise.all([
    local.request<ExecutionEnvironmentDescriptor>("server.getEnvironment"),
    remote.request<ExecutionEnvironmentDescriptor>("server.getEnvironment"),
  ]);
  const threadId = randomUUID();
  const title = "Handoff source fixture";
  await local.request("orchestration.dispatchCommand", {
    type: "thread.create",
    threadId,
    title,
    projectId,
    commandId: randomUUID(),
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: "handoff-fixture",
    workingDirectory: path.join(repositories.source, repositories.relativeDirectory),
    worktreePath: null,
    createdAt: new Date().toISOString(),
  });
  const readThread = async (rpc: WorkspaceRpc, id: string) =>
    (
      await rpc.request<OrchestrationThreadDetailSnapshot | null>(
        "orchestration.getThreadDetailSnapshot",
        { threadId: id },
      )
    )?.thread;
  const send = (rpc: WorkspaceRpc, id: string, text: string, runtimeMode: string) =>
    rpc.request("orchestration.dispatchCommand", {
      type: "thread.turn.start",
      commandId: randomUUID(),
      threadId: id,
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      envMode: "local",
      message: { messageId: randomUUID(), role: "user", text, attachments: [] },
      createdAt: new Date().toISOString(),
    });
  const prompt =
    "Please finish the parser update. I staged the parser changes and left a separate draft edit for the next turn.";
  // Use concise fixture copy for a PR screenshot. The ordinary run retains
  // the large Unicode payload, and both runs transfer the full binary package.
  const sourcePrompt =
    process.env.SYNARA_E2E_HANDOFF_READABLE === "1" ? prompt : `${prompt}\n${"🙂".repeat(50_000)}`;
  await send(local, threadId, sourcePrompt, "full-access");
  const waitSettled = (rpc: WorkspaceRpc, id: string) =>
    expect
      .poll(
        async () => {
          const thread = await readThread(rpc, id);
          return {
            turn: thread?.latestTurn?.state,
            // Turn completion precedes checkpoint projection, which can still block export.
            checkpointed: thread?.checkpoints.some((c) => c.turnId === thread.latestTurn?.turnId),
            session: thread?.session?.status,
            activeTurn: thread?.session?.activeTurnId,
          };
        },
        { timeout: 15_000 },
      )
      .toEqual({ turn: "completed", checkpointed: true, session: "ready", activeTurn: null });
  await waitSettled(local, threadId);
  const source = await readThread(local, threadId);
  const request = Schema.decodeUnknownSync(RemoteThreadHandoffInput)({
    operationId: randomUUID(),
    source: { environmentId: controller.environmentId, threadId },
    destination: { environmentId: host.environmentId, projectId, model: modelSelection },
  });
  // Neither an inbound paired client nor a local client impersonating one can forward the operation.
  await expect(remote.request(WS_METHODS.remoteThreadHandoff, request)).rejects.toThrow(
    "Owner authorization",
  );
  await expect(local.request(WS_METHODS.remoteThreadHandoffExport, request.source)).rejects.toThrow(
    "authenticated paired computer",
  );
  const forwardStart = performance.now();
  await local.sendWithoutReply(WS_METHODS.remoteThreadHandoff, request);
  const copies = async () =>
    (
      await remote.request<OrchestrationShellSnapshot>("orchestration.getShellSnapshot")
    ).threads.filter((thread) => thread.title === title);
  try {
    await expect.poll(copies, { timeout: 35_000 }).toHaveLength(1);
  } catch (error) {
    // Surface a protocol refusal that the intentionally discarded reply hid.
    await requestLocalThreadHandoff(input.controllerDir, request);
    throw error;
  }
  const forwardMs = Math.round(performance.now() - forwardStart);
  const destinationThreadId = (await copies())[0]!.id;
  const imported = await readThread(remote, destinationThreadId);
  if (!imported?.worktreePath) throw new Error("Handoff did not create an isolated worktree.");
  const importedCwd = path.join(imported.worktreePath, repositories.relativeDirectory);
  expect(imported).toMatchObject({
    projectId,
    branch: null,
    workingDirectory: importedCwd,
    envMode: "worktree",
    runtimeMode: "approval-required",
    session: null,
    handoff: {
      sourceEnvironmentId: controller.environmentId,
      sourceThreadId: threadId,
      bootstrapStatus: "pending",
    },
  });
  await repositories.assertRestored(imported.worktreePath);
  expect(imported?.messages.map(({ role, text }) => ({ role, text }))).toEqual(
    source?.messages.map(({ role, text }) => ({ role, text })),
  );
  expect(await readThread(local, destinationThreadId)).toBeUndefined();
  expect(await readThread(local, threadId)).toMatchObject({
    title,
    runtimeMode: "full-access",
    messages: source?.messages,
  });
  await input.openDestination();

  // Resolve the original lost reply using only the destination's durable state.
  await local.request("orchestration.dispatchCommand", {
    type: "thread.delete",
    commandId: randomUUID(),
    threadId,
  });
  expect(await readThread(local, threadId)).toBeUndefined();
  const recovered = await requestLocalThreadHandoff(input.controllerDir, request);
  expect(recovered).toMatchObject({
    threadId: destinationThreadId,
    environmentId: host.environmentId,
    projectId,
  });
  expect(await copies()).toHaveLength(1);
  await expect(
    requestLocalThreadHandoff(input.controllerDir, {
      ...request,
      source: { ...request.source, threadId: ThreadId.makeUnsafe(randomUUID()) },
    }),
  ).rejects.toThrow("already used with different arguments");

  await input.sendContinuation("Pick up the parser work from the transferred checkout.");
  await waitSettled(remote, destinationThreadId);
  expect((await readThread(remote, destinationThreadId))?.handoff?.bootstrapStatus).toBe(
    "completed",
  );
  const evidence = await fs.readFile(path.join(input.hostDir, "fixture-provider.jsonl"), "utf8");
  expect(
    evidence
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toContainEqual({
    kind: "handoff-continuation",
    cwd: await fs.realpath(importedCwd),
    hasContext: true,
  });

  const reverse = Schema.decodeUnknownSync(RemoteThreadHandoffInput)({
    operationId: randomUUID(),
    source: { environmentId: host.environmentId, threadId: destinationThreadId },
    destination: { environmentId: controller.environmentId, projectId, model: modelSelection },
  });
  const reverseStart = performance.now();
  const returned = await requestLocalThreadHandoff(input.controllerDir, reverse);
  const reverseMs = Math.round(performance.now() - reverseStart);
  expect(returned).toMatchObject({ environmentId: controller.environmentId, projectId });
  const reverseCopy = await readThread(local, returned.threadId);
  if (!reverseCopy?.worktreePath)
    throw new Error("Reverse handoff did not create an isolated worktree.");
  await repositories.assertRestored(reverseCopy.worktreePath);
  expect(reverseCopy.workingDirectory).toBe(
    path.join(reverseCopy.worktreePath, repositories.relativeDirectory),
  );
  expect(reverseCopy?.messages.map(({ role, text }) => ({ role, text }))).toEqual(
    (await readThread(remote, destinationThreadId))?.messages.map(({ role, text }) => ({
      role,
      text,
    })),
  );
  const menuThreadId = await input.handoffThroughMenu();
  expect(menuThreadId).not.toBe(returned.threadId);
  const menuCopy = await readThread(local, menuThreadId);
  expect(menuCopy).toMatchObject({
    projectId,
    handoff: { sourceEnvironmentId: host.environmentId, sourceThreadId: destinationThreadId },
  });
  if (!menuCopy?.worktreePath) throw new Error("The confirmed menu handoff has no worktree.");
  expect(menuCopy.worktreePath).not.toBe(reverseCopy.worktreePath);
  await repositories.assertRestored(menuCopy.worktreePath);
  if (process.env.SYNARA_E2E_EVIDENCE) {
    await fs.mkdir(process.env.SYNARA_E2E_EVIDENCE, { recursive: true });
    await fs.writeFile(
      path.join(process.env.SYNARA_E2E_EVIDENCE, "remote-thread-handoff.json"),
      JSON.stringify({
        sourcePromptBytes: Buffer.byteLength(sourcePrompt),
        untrackedBytes: repositories.binaryBytes,
        forwardMs,
        reverseMs,
      }),
    );
  }
}
