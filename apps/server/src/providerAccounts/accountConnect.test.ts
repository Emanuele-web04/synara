import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderAccountsBeginConnectInput } from "@synara/contracts";
import {
  accountDir,
  accountAgentHome,
  accountSecretPath,
  secretsDir,
} from "@synara/shared/providerAccounts/accountPaths";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeAccountConnect, type AccountConnectShape } from "./accountConnect";
import { makeAccountResolver } from "./accountResolver";
import {
  makeAccountStorage,
  ProviderAccountStorageError,
  type AccountStorageShape,
} from "./accountStorage";
import { makeCliIntegration } from "./cliIntegration";
import { makeDoctorReport } from "./doctorReport";
import type { OAuthLoginOutcome, OAuthLoginRunner } from "./oauthLogin";

const expectFailureDetail = async (
  effect: Effect.Effect<unknown, { readonly detail: string }>,
  pattern: RegExp,
) => {
  const failure = await Effect.runPromise(Effect.flip(effect));
  expect(failure.detail).toMatch(pattern);
};

const waitFor = async (predicate: () => boolean, timeoutMs = 2_000) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition.");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("accountConnect", () => {
  let root: string;
  let storage: AccountStorageShape;
  let connect: AccountConnectShape;
  let resolveLogin: ((outcome: OAuthLoginOutcome) => void) | null;
  let cancelled: boolean;
  let profileHomes: string[];

  const fakeOauthRunner: OAuthLoginRunner = (request) => {
    profileHomes.push(request.profileHome);
    const done = new Promise<OAuthLoginOutcome>((resolve) => {
      resolveLogin = resolve;
    });
    request.onVerification({ verificationUrl: "https://example.com/device", userCode: "AB-12" });
    return {
      done,
      cancel: () => {
        cancelled = true;
      },
    };
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "synara-connect-"));
    storage = makeAccountStorage({ root });
    connect = makeAccountConnect({
      storage,
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    resolveLogin = null;
    cancelled = false;
    profileHomes = [];
    await Effect.runPromise(storage.ensureRoot);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("restores a hidden account without activating or replacing its credential", async () => {
    await Effect.runPromise(
      connect.beginConnect({
        kind: "agent-api-key",
        provider: "cursor",
        apiKey: "restore-test-key",
      }),
    );
    await Effect.runPromise(connect.hide("cursor", 1));
    expect(await Effect.runPromise(storage.isAccountHidden("cursor", 1))).toBe(true);
    expect(await Effect.runPromise(storage.readActiveOrdinal("cursor"))).toBe(0);
    await Effect.runPromise(connect.hide("cursor", 1, false));
    expect(await Effect.runPromise(storage.isAccountHidden("cursor", 1))).toBe(false);
    expect(await Effect.runPromise(storage.readActiveOrdinal("cursor"))).toBe(0);
    expect(await Effect.runPromise(storage.readSecret("cursor", 1, "agent"))).toBe(
      "restore-test-key",
    );
    await expectFailureDetail(connect.hide("cursor", 0, false), /native account/);
    await expectFailureDetail(connect.hide("cursor", 99, false), /no longer exists/);
  });

  it("removes the pending directory and inaccessible operation when OAuth setup fails", async () => {
    let failedOperationId = "";
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writePendingOperation: (_provider, operationId) => {
          failedOperationId = operationId;
          return Effect.fail(
            new ProviderAccountStorageError({
              operation: "test",
              detail: "pending metadata failed",
            }),
          );
        },
      },
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    await expectFailureDetail(
      broken.beginConnect({ kind: "agent-oauth", provider: "codex" }),
      /pending metadata failed/,
    );
    expect(profileHomes).toEqual([]);
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([]);
    await expectFailureDetail(broken.getConnectStatus(failedOperationId), /not found|unknown/i);
  });

  it("removes pending state if the OAuth runner cannot start", async () => {
    const broken = makeAccountConnect({
      storage,
      oauthLoginRunners: {
        codex: () => {
          throw new Error("spawn failed");
        },
      },
    });
    await expectFailureDetail(
      broken.beginConnect({ kind: "agent-oauth", provider: "codex" }),
      /Could not start/,
    );
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([]);
  });

  it("rejects unsupported provider/surface/auth combinations", async () => {
    await expectFailureDetail(
      connect.beginConnect({ kind: "agent-oauth", provider: "cursor" }),
      /not supported/,
    );
    await expectFailureDetail(
      connect.beginConnect({ kind: "app-oauth", provider: "codex" }),
      /not supported/,
    );
  });

  it("connects an API-key account transactionally and activates the first one", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey: "key_test1234" }),
    );
    const status = await Effect.runPromise(connect.getConnectStatus(operationId));
    expect(status.state).toBe("succeeded");
    expect(status.ordinal).toBe(1);

    const record = await Effect.runPromise(storage.readAccount("cursor", 1));
    expect(record?.agent?.state).toBe("connected");
    expect(record?.agent?.authMethod).toBe("apiKey");
    await expect(Effect.runPromise(storage.readSecret("cursor", 1, "agent"))).resolves.toBe(
      "key_test1234",
    );
    await expect(Effect.runPromise(storage.readActiveOrdinal("cursor"))).resolves.toBe(1);
  });

  it("reconnects an existing API-key account in place with a new key", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "xai-old" }),
    );
    const before = await Effect.runPromise(storage.readAccount("grok", 1));
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({
        kind: "agent-api-key",
        provider: "grok",
        ordinal: 1,
        apiKey: "xai-new",
      }),
    );
    const status = await Effect.runPromise(connect.getConnectStatus(operationId));
    expect(status.state).toBe("succeeded");
    expect(status.ordinal).toBe(1);
    const after = await Effect.runPromise(storage.readAccount("grok", 1));
    expect(after?.agent?.generation).toBe((before?.agent?.generation ?? 0) + 1);
    await expect(Effect.runPromise(storage.readSecret("grok", 1, "agent"))).resolves.toBe(
      "xai-new",
    );
  });

  it("removes staged secrets and the reserved slot when the record commit fails", async () => {
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeAccount: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "record write failed" }),
          ),
      },
    });
    await expectFailureDetail(
      broken.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "new-key" }),
      /record write failed/,
    );
    expect(existsSync(accountSecretPath(root, "grok", 1, "agent", 1))).toBe(false);
    await expect(Effect.runPromise(storage.listOrdinals("grok"))).resolves.toEqual([]);
  });

  it("keeps the old record and key together when reconnect cannot commit", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "old-key" }),
    );
    const before = await Effect.runPromise(storage.readAccount("grok", 1));
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeAccount: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "record write failed" }),
          ),
      },
    });
    await expectFailureDetail(
      broken.beginConnect({
        kind: "agent-api-key",
        provider: "grok",
        ordinal: 1,
        apiKey: "new-key",
      }),
      /record write failed/,
    );
    await expect(Effect.runPromise(storage.readAccount("grok", 1))).resolves.toEqual(before);
    await expect(Effect.runPromise(storage.readSecret("grok", 1, "agent"))).resolves.toBe(
      "old-key",
    );
    expect(existsSync(accountSecretPath(root, "grok", 1, "agent", 2))).toBe(false);
  });

  it("never rolls an old secret underneath a committed record after activation fails", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "old-key" }),
    );
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        readActiveOrdinal: () => Effect.succeed(null),
        writeActiveOrdinal: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "pointer write failed" }),
          ),
      },
    });
    await expectFailureDetail(
      broken.beginConnect({
        kind: "agent-api-key",
        provider: "grok",
        ordinal: 1,
        apiKey: "new-key",
      }),
      /pointer write failed/,
    );
    const record = await Effect.runPromise(storage.readAccount("grok", 1));
    expect(record?.agent?.generation).toBe(2);
    await expect(Effect.runPromise(storage.readSecret("grok", 1, "agent"))).resolves.toBe(
      "new-key",
    );
  });

  it("clears the active pointer when its agent binding is disconnected", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "test-key" }),
    );
    await Effect.runPromise(connect.disconnectBinding("grok", 1, "agent"));
    await expect(Effect.runPromise(storage.readActiveOrdinal("grok"))).resolves.toBe(0);
  });

  it("preserves the default and credential when disconnect fails to write the account", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "test-key" }),
    );
    const before = await Effect.runPromise(storage.readAccount("grok", 1));
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeAccount: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "account write failed" }),
          ),
      },
    });

    await expectFailureDetail(broken.disconnectBinding("grok", 1, "agent"), /account write failed/);
    await expect(Effect.runPromise(storage.readActiveOrdinal("grok"))).resolves.toBe(1);
    await expect(Effect.runPromise(storage.readAccount("grok", 1))).resolves.toEqual(before);
    await expect(Effect.runPromise(storage.readSecret("grok", 1, "agent"))).resolves.toBe(
      "test-key",
    );
  });

  it("blocks new launches if a committed disconnect cannot reset the active pointer", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "test-key" }),
    );
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeActiveOrdinal: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "pointer write failed" }),
          ),
      },
    });

    await expectFailureDetail(broken.disconnectBinding("grok", 1, "agent"), /pointer write failed/);
    await expect(Effect.runPromise(storage.readActiveOrdinal("grok"))).resolves.toBe(1);
    await expect(Effect.runPromise(storage.readAccount("grok", 1))).resolves.toMatchObject({
      agent: { generation: 2, state: "needs-auth" },
    });
    const resolver = makeAccountResolver({ storage });
    await expectFailureDetail(
      resolver.resolveAccountLaunch({ provider: "grok", surface: "agent" }),
      /no connected agent binding/,
    );

    await Effect.runPromise(connect.disconnectBinding("grok", 1, "agent"));
    await expect(Effect.runPromise(storage.readActiveOrdinal("grok"))).resolves.toBe(0);
    await expect(Effect.runPromise(storage.readSecret("grok", 1, "agent"))).resolves.toBeNull();
  });

  it("rejects reconnecting a slot that does not exist", async () => {
    await expectFailureDetail(
      connect.beginConnect({ kind: "agent-api-key", provider: "grok", ordinal: 9, apiKey: "x" }),
      /missing account/,
    );
  });

  it("drives the OAuth lifecycle: verification info, finalize, success", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    const waiting = await Effect.runPromise(connect.getConnectStatus(operationId));
    expect(waiting.state).toBe("waiting-for-user");
    expect(waiting.verificationUrl).toBe("https://example.com/device");
    expect(waiting.userCode).toBe("AB-12");

    resolveLogin!({ ok: true, identityHint: "k***@example.com" });
    let status = waiting;
    await waitFor(() => {
      status = Effect.runSync(connect.getConnectStatus(operationId));
      return status.state === "succeeded";
    });
    expect(status.ordinal).toBe(1);
    const record = await Effect.runPromise(storage.readAccount("codex", 1));
    expect(record?.agent?.state).toBe("connected");
    expect(record?.identity?.hint).toBe("k***@example.com");
  });

  it("marks the operation failed when the login process fails", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    resolveLogin!({ ok: false, error: "login exited with code 1" });
    let status = await Effect.runPromise(connect.getConnectStatus(operationId));
    await waitFor(() => {
      status = Effect.runSync(connect.getConnectStatus(operationId));
      return status.state === "failed";
    });
    expect(status.error).toContain("login exited");
    await expect(Effect.runPromise(storage.listOrdinals("codex"))).resolves.toEqual([]);
  });

  it("cancels a waiting OAuth operation and cleans its pending directory", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    const status = await Effect.runPromise(connect.cancelConnect(operationId));
    expect(status.state).toBe("cancelled");
    expect(cancelled).toBe(true);
    await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([]);
  });

  it("keeps the staged home until asynchronous cancellation proves exit", async () => {
    let finishStop!: () => void;
    let stopRequested = false;
    const stopped = new Promise<void>((resolve) => {
      finishStop = resolve;
    });
    const waiting = makeAccountConnect({
      storage,
      oauthLoginRunners: {
        codex: (request) => ({
          ...fakeOauthRunner(request),
          cancel: () => {
            stopRequested = true;
            return stopped;
          },
        }),
      },
    });
    const { operationId } = await Effect.runPromise(
      waiting.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    const cancellation = Effect.runPromise(waiting.cancelConnect(operationId));
    await waitFor(() => stopRequested);
    expect(Effect.runSync(waiting.getConnectStatus(operationId))).toMatchObject({
      state: "waiting-for-user",
    });
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([operationId]);
    finishStop();
    expect(await cancellation).toMatchObject({ state: "cancelled" });
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([]);
  });

  it("retains staged credentials and reports failure when process exit is unproven", async () => {
    const unproven = makeAccountConnect({
      storage,
      oauthLoginRunners: {
        codex: (request) => ({
          ...fakeOauthRunner(request),
          cancel: async () => {
            throw new Error("unproven process exit");
          },
        }),
      },
    });
    const { operationId } = await Effect.runPromise(
      unproven.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    await expectFailureDetail(unproven.cancelConnect(operationId), /exit could not be verified/);
    expect(Effect.runSync(unproven.getConnectStatus(operationId))).toMatchObject({
      state: "failed",
    });
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([operationId]);
  });

  it("does not report cancelled when staged-directory cleanup fails", async () => {
    const failedCleanup = makeAccountConnect({
      storage: {
        ...storage,
        cancelPendingDirectory: () =>
          Effect.fail(
            new ProviderAccountStorageError({ operation: "test", detail: "cleanup rejected" }),
          ),
      },
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    const { operationId } = await Effect.runPromise(
      failedCleanup.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    await expectFailureDetail(failedCleanup.cancelConnect(operationId), /cleanup rejected/);
    expect(Effect.runSync(failedCleanup.getConnectStatus(operationId))).toMatchObject({
      state: "failed",
      error: "Login stopped, but staged-profile cleanup failed.",
    });
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([operationId]);
  });

  it("does not reclaim a timed-out home without process-exit proof", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    resolveLogin!({ ok: false, error: "Exit unproven", processExitUnproven: true });
    await waitFor(() => Effect.runSync(connect.getConnectStatus(operationId)).state === "failed");
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([operationId]);
  });

  it("refuses to activate accounts without a connected agent binding", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey: "key_a" }),
    );
    await Effect.runPromise(connect.disconnectBinding("cursor", 1, "agent"));
    await expectFailureDetail(connect.setActive("cursor", 1), /agent binding/);
    await expectFailureDetail(connect.setActive("cursor", 9), /missing/);
    await Effect.runPromise(connect.setActive("cursor", 0));
    await expect(Effect.runPromise(storage.readActiveOrdinal("cursor"))).resolves.toBe(0);
  });

  it("disconnects surfaces independently and deletes the agent secret", async () => {
    await Effect.runPromise(
      connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey: "key_b" }),
    );
    await Effect.runPromise(connect.disconnectBinding("cursor", 1, "agent"));
    const record = await Effect.runPromise(storage.readAccount("cursor", 1));
    expect(record?.agent?.state).toBe("needs-auth");
    expect(record?.agent?.generation).toBe(2);
    await expect(Effect.runPromise(storage.readSecret("cursor", 1, "agent"))).resolves.toBeNull();
  });

  it("persists non-secret operation metadata into the pending directory", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    const raw = await Effect.runPromise(storage.readPendingOperation("codex", operationId));
    expect(raw).not.toBeNull();
    const metadata = JSON.parse(raw!) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      operationId,
      provider: "codex",
      surface: "agent",
      authMethod: "oauth",
    });
    expect(JSON.stringify(metadata)).not.toContain("apiKey");
  });

  it("returns the committed outcome when cancellation races finalization after credentials move", async () => {
    let releaseMove!: () => void;
    let didMove!: () => void;
    const pausedMove = new Promise<void>((resolve) => {
      releaseMove = resolve;
    });
    const moveCompleted = new Promise<void>((resolve) => {
      didMove = resolve;
    });
    const racing = makeAccountConnect({
      storage: {
        ...storage,
        finalizePendingDirectory: (provider, operationId) =>
          storage.finalizePendingDirectory(provider, operationId).pipe(
            Effect.tap(() =>
              Effect.promise(() => {
                didMove();
                return pausedMove;
              }),
            ),
          ),
      },
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    const { operationId } = await Effect.runPromise(
      racing.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    resolveLogin!({ ok: true });
    await moveCompleted;
    const cancellation = Effect.runPromise(racing.cancelConnect(operationId));
    releaseMove();
    expect(await cancellation).toMatchObject({ state: "succeeded", ordinal: 1 });
    expect(Effect.runSync(racing.getConnectStatus(operationId)).state).toBe("succeeded");
    expect(await Effect.runPromise(storage.readAccount("codex", 1))).not.toBeNull();
    expect(await Effect.runPromise(storage.readActiveOrdinal("codex"))).toBe(1);
    expect(cancelled).toBe(false);
  });

  it("reclaims a fresh OAuth slot when its account record cannot commit", async () => {
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeAccount: () =>
          Effect.fail(
            new ProviderAccountStorageError({
              operation: "test",
              detail: "record write failed",
            }),
          ),
      },
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    const { operationId } = await Effect.runPromise(
      broken.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    resolveLogin!({ ok: true });
    await waitFor(() => Effect.runSync(broken.getConnectStatus(operationId)).state === "failed");
    expect(await Effect.runPromise(storage.listOrdinals("codex"))).toEqual([]);
    expect(await Effect.runPromise(storage.listPendingOperations("codex"))).toEqual([]);
  });

  it("preserves committed OAuth credentials after a post-rename durability error", async () => {
    const broken = makeAccountConnect({
      storage: {
        ...storage,
        writeAccount: (record) =>
          storage.writeAccount(record).pipe(
            Effect.andThen(
              Effect.fail(
                new ProviderAccountStorageError({
                  operation: "test",
                  detail: "directory sync failed",
                }),
              ),
            ),
          ),
      },
      oauthLoginRunners: { codex: fakeOauthRunner },
    });
    const { operationId } = await Effect.runPromise(
      broken.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    writeFileSync(join(profileHomes.at(-1)!, "auth.json"), "committed-credential");
    resolveLogin!({ ok: true });
    await waitFor(() => Effect.runSync(broken.getConnectStatus(operationId)).state === "failed");
    expect(await Effect.runPromise(storage.readAccount("codex", 1))).not.toBeNull();
    expect(readFileSync(join(accountAgentHome(root, "codex", 1), "auth.json"), "utf8")).toBe(
      "committed-credential",
    );
  });

  it("does not leak operation.json into the finalized account directory", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    resolveLogin!({ ok: true });
    await waitFor(
      () => Effect.runSync(connect.getConnectStatus(operationId)).state === "succeeded",
    );
    const leaked = await Effect.runPromise(
      storage.readPendingOperation("codex", operationId).pipe(Effect.orElseSucceed(() => null)),
    );
    expect(leaked).toBeNull();
    expect(existsSync(join(root, "accounts", "codex", "1", "operation.json"))).toBe(false);
  });

  it("recovers an interrupted OAuth connect as terminal after a restart", async () => {
    const { operationId } = await Effect.runPromise(
      connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
    );
    // Simulate a server restart: a fresh service over the same root.
    const restarted = makeAccountConnect({ storage: makeAccountStorage({ root }) });
    await Effect.runPromise(restarted.recoverInterruptedOperations);
    const status = await Effect.runPromise(restarted.getConnectStatus(operationId));
    expect(status.state).toBe("failed");
    expect(status.error).toMatch(/interrupted by a server restart/);
    expect(status.provider).toBe("codex");
    await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([
      operationId,
    ]);
    await expect(Effect.runPromise(storage.listOrdinals("codex"))).resolves.toEqual([]);
  });

  describe("OAuth reconnect staging", () => {
    const liveAuthPath = () => join(root, "accounts", "codex", "1", "agent", "home", "auth.json");

    const finishLogin = (credentials: string) => {
      const home = profileHomes.at(-1)!;
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "auth.json"), credentials);
      resolveLogin!({ ok: true });
    };

    const connectFirstAccount = async () => {
      const { operationId } = await Effect.runPromise(
        connect.beginConnect({ kind: "agent-oauth", provider: "codex" }),
      );
      finishLogin("old-credentials");
      await waitFor(
        () => Effect.runSync(connect.getConnectStatus(operationId)).state === "succeeded",
      );
    };

    const beginReconnect = async () => {
      const { operationId } = await Effect.runPromise(
        connect.beginConnect({ kind: "agent-oauth", provider: "codex", ordinal: 1 }),
      );
      return operationId;
    };

    it("runs the login in a pending directory, never the live home", async () => {
      await connectFirstAccount();
      await beginReconnect();
      const reconnectHome = profileHomes.at(-1)!;
      expect(reconnectHome).toContain(join(root, "pending", "codex"));
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
    });

    it("swaps staged credentials into the live home only on success", async () => {
      await connectFirstAccount();
      const before = await Effect.runPromise(storage.readAccount("codex", 1));
      const operationId = await beginReconnect();
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      finishLogin("new-credentials");
      await waitFor(
        () => Effect.runSync(connect.getConnectStatus(operationId)).state === "succeeded",
      );
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      const after = await Effect.runPromise(storage.readAccount("codex", 1));
      expect(
        readFileSync(
          join(accountAgentHome(root, "codex", 1, after?.agent?.homeVersion), "auth.json"),
          "utf8",
        ),
      ).toBe("new-credentials");
      expect(after?.agent?.generation).toBe((before?.agent?.generation ?? 0) + 1);
      await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([]);
      await expect(Effect.runPromise(storage.listOrdinals("codex"))).resolves.toEqual([1]);
    });

    it("leaves live credentials untouched when the reconnect login fails", async () => {
      await connectFirstAccount();
      const operationId = await beginReconnect();
      resolveLogin!({ ok: false, error: "login timed out" });
      await waitFor(() => Effect.runSync(connect.getConnectStatus(operationId)).state === "failed");
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([]);
    });

    it("leaves live credentials untouched when the reconnect is cancelled", async () => {
      await connectFirstAccount();
      const operationId = await beginReconnect();
      const status = await Effect.runPromise(connect.cancelConnect(operationId));
      expect(status.state).toBe("cancelled");
      expect(cancelled).toBe(true);
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([]);
    });

    it("recovers an interrupted reconnect after a restart without touching live credentials", async () => {
      await connectFirstAccount();
      const operationId = await beginReconnect();
      // Simulate a server restart: a fresh service over the same root.
      const restarted = makeAccountConnect({ storage: makeAccountStorage({ root }) });
      await Effect.runPromise(restarted.recoverInterruptedOperations);
      const status = await Effect.runPromise(restarted.getConnectStatus(operationId));
      expect(status.state).toBe("failed");
      expect(status.error).toMatch(/interrupted by a server restart/);
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      await expect(Effect.runPromise(storage.listPendingOperations("codex"))).resolves.toEqual([
        operationId,
      ]);
    });

    it("repairs a reconnect swap that died mid-commit on the next startup", async () => {
      await connectFirstAccount();
      const liveHome = join(root, "accounts", "codex", "1", "agent", "home");
      const backup = join(root, "accounts", "codex", "1", "agent", "home.reconnect-backup");
      // Simulate a crash between parking the live home and installing the
      // staged one: only the backup remains.
      renameSync(liveHome, backup);
      const restarted = makeAccountConnect({ storage: makeAccountStorage({ root }) });
      await Effect.runPromise(restarted.recoverInterruptedOperations);
      expect(readFileSync(liveAuthPath(), "utf8")).toBe("old-credentials");
      expect(existsSync(backup)).toBe(false);
    });
  });

  it("protects the native account 0 from disconnect and hide", async () => {
    await expectFailureDetail(connect.disconnectBinding("codex", 0, "agent"), /native account/);
    await expectFailureDetail(connect.hide("codex", 0), /native account/);
  });

  describe("capability matrix at beginConnect", () => {
    const matrix: ReadonlyArray<{
      readonly request: ProviderAccountsBeginConnectInput;
      readonly supported: boolean;
    }> = [
      { request: { kind: "agent-api-key", provider: "codex", apiKey: "k" }, supported: true },
      { request: { kind: "agent-api-key", provider: "claudeAgent", apiKey: "k" }, supported: true },
      { request: { kind: "agent-api-key", provider: "cursor", apiKey: "k" }, supported: true },
      { request: { kind: "agent-api-key", provider: "grok", apiKey: "k" }, supported: true },
      { request: { kind: "agent-oauth", provider: "codex" }, supported: true },
      { request: { kind: "agent-oauth", provider: "claudeAgent" }, supported: false },
      { request: { kind: "agent-oauth", provider: "cursor" }, supported: false },
      { request: { kind: "agent-oauth", provider: "grok" }, supported: false },
      { request: { kind: "app-oauth", provider: "codex" }, supported: false },
      { request: { kind: "app-oauth", provider: "claudeAgent" }, supported: false },
      { request: { kind: "app-oauth", provider: "cursor" }, supported: false },
      { request: { kind: "app-oauth", provider: "grok" }, supported: false },
    ];

    it.each(matrix)("$request.kind for $request.provider", async ({ request, supported }) => {
      if (supported) {
        const { operationId } = await Effect.runPromise(connect.beginConnect(request));
        expect(operationId).toBeTruthy();
      } else {
        await expectFailureDetail(connect.beginConnect(request), /not supported/);
      }
    });
  });

  describe("secret hygiene", () => {
    const apiKey = "sk-hygiene-secret-000042";

    it("never echoes the API key in connect status objects", async () => {
      const { operationId } = await Effect.runPromise(
        connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey }),
      );
      const status = await Effect.runPromise(connect.getConnectStatus(operationId));
      expect(JSON.stringify(status)).not.toContain(apiKey);
    });

    it("never echoes the API key in connect failure details", async () => {
      const failure = await Effect.runPromise(
        Effect.flip(
          connect.beginConnect({ kind: "agent-api-key", provider: "grok", ordinal: 9, apiKey }),
        ),
      );
      expect(JSON.stringify(failure)).not.toContain(apiKey);
    });

    it("never echoes the API key when the secret write itself fails", async () => {
      // A directory squatting on the secret path makes the write fail.
      mkdirSync(accountSecretPath(root, "grok", 1, "agent", 1), { recursive: true });
      const failure = await Effect.runPromise(
        Effect.flip(connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey })),
      );
      expect(JSON.stringify(failure.detail)).not.toContain(apiKey);
    });

    it("never echoes the API key in resolver error details", async () => {
      await Effect.runPromise(
        connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey }),
      );
      await Effect.runPromise(storage.deleteSecret("cursor", 1, "agent"));
      const resolver = makeAccountResolver({ storage });
      const failure = await Effect.runPromise(
        Effect.flip(resolver.resolveAccountLaunch({ provider: "cursor", surface: "agent" })),
      );
      expect(JSON.stringify(failure)).not.toContain(apiKey);
    });

    it("never echoes the API key in the doctor report", async () => {
      await Effect.runPromise(
        connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey }),
      );
      const doctor = makeDoctorReport({
        storage,
        cliIntegration: makeCliIntegration({ root, env: { PATH: "" } }),
      });
      const report = await Effect.runPromise(doctor.generate);
      expect(JSON.stringify(report)).not.toContain(apiKey);
    });

    it("writes secrets 0o600 inside 0o700 directories", async () => {
      await Effect.runPromise(
        connect.beginConnect({ kind: "agent-api-key", provider: "cursor", apiKey }),
      );
      const secretMode = statSync(accountSecretPath(root, "cursor", 1, "agent", 1)).mode & 0o777;
      expect(secretMode).toBe(0o600);
      expect(statSync(secretsDir(root)).mode & 0o777).toBe(0o700);
      expect(statSync(accountDir(root, "cursor", 1)).mode & 0o777).toBe(0o700);
    });
  });

  describe("cross-provider isolation", () => {
    it("keeps concurrent same-ordinal accounts of different providers fully separate", async () => {
      await Promise.all([
        Effect.runPromise(
          connect.beginConnect({ kind: "agent-api-key", provider: "codex", apiKey: "sk-codex-1" }),
        ),
        Effect.runPromise(
          connect.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "xai-grok-1" }),
        ),
      ]);
      await expect(Effect.runPromise(storage.readActiveOrdinal("codex"))).resolves.toBe(1);
      await expect(Effect.runPromise(storage.readActiveOrdinal("grok"))).resolves.toBe(1);

      const resolver = makeAccountResolver({ storage });
      const codexLaunch = await Effect.runPromise(
        resolver.resolveAccountLaunch({ provider: "codex", surface: "agent" }),
      );
      const grokLaunch = await Effect.runPromise(
        resolver.resolveAccountLaunch({ provider: "grok", surface: "agent" }),
      );

      expect(codexLaunch.environment.OPENAI_API_KEY).toBe("sk-codex-1");
      expect(codexLaunch.environment.CODEX_HOME).toContain(join("codex", "1"));
      // Conflicting inherited codex vars are marked unset, and no grok
      // credentials appear anywhere in the codex launch environment.
      expect(codexLaunch.environment.OPENAI_BASE_URL).toBe("");
      expect(JSON.stringify(codexLaunch.environment)).not.toContain("xai-grok-1");
      expect(codexLaunch.environment.XAI_API_KEY).toBeUndefined();

      expect(grokLaunch.environment.XAI_API_KEY).toBe("xai-grok-1");
      expect(grokLaunch.environment.GROK_HOME).toContain(join("grok", "1"));
      expect(grokLaunch.environment.GROK_CODE_XAI_API_KEY).toBe("");
      expect(JSON.stringify(grokLaunch.environment)).not.toContain("sk-codex-1");
      expect(grokLaunch.environment.OPENAI_API_KEY).toBeUndefined();
    });
  });
});
