import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ORCHESTRATION_WS_METHODS, ThreadId, type ServerProviderStatus } from "@synara/contracts";
import { Cause, Effect, FileSystem } from "effect";
import { vi } from "vitest";

import { AuthError } from "./auth/Services/ServerAuth";
import { RemoteSessionRegistry } from "./remoteSessions/sessionRegistry";
import { makeServerRuntimeStartup } from "./serverRuntimeStartup";
import {
  CurrentWsSessionRole,
  provideWsConnectionSession,
  type WsSessionRole,
} from "./wsConnectionSessions";
import { projectProviderStatusesForWsSession } from "./wsOwnerOnly";
import {
  authenticateRpcWebSocketUpgrade,
  authorizeDeviceFrameWebSocketUpgrade,
  canManageExternalMcp,
  makeQuitResumeRpcHandlers,
} from "./wsRpc";

it("reserves external MCP management for owner sessions", () => {
  assert.isTrue(canManageExternalMcp("owner"));
  assert.isFalse(canManageExternalMcp("client"));
});

const quitResumeRequest = {
  threadIds: [ThreadId.makeUnsafe("local-chat")],
  continuationPrompt: "Continue the chat.",
};

const makeQuitResumeAuthFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "synara-quit-rpc-auth-" });
  const recordPath = `${directory}/quit-resume.json`;
  const startup = yield* makeServerRuntimeStartup;
  yield* startup.markCommandReady;
  const getReadModel = vi.fn(() => Effect.succeed({ threads: [] }));
  const dispatch = vi.fn(() => Effect.void);
  const handlers = makeQuitResumeRpcHandlers({
    recordPath,
    enqueueCommand: startup.enqueueCommand,
    getReadModel,
    dispatch,
  });
  const forRole = <A, E, R>(role: WsSessionRole, effect: Effect.Effect<A, E, R>) =>
    provideWsConnectionSession(effect, {
      role,
      attachmentPrincipal: { ownerKind: "session", ownerId: `quit-fixture-${role}` },
    });
  return {
    prepare: handlers[ORCHESTRATION_WS_METHODS.prepareQuitResume],
    cancel: handlers[ORCHESTRATION_WS_METHODS.cancelQuitResume],
    forRole,
    getReadModel,
    dispatch,
    readRecord: fs.readFileString(recordPath),
  };
});

it.effect.each(["prepare", "cancel"] as const)(
  "denies paired quit resume %s before reading the snapshot or changing the owner's record",
  (operation) =>
    Effect.gen(function* () {
      const { prepare, cancel, forRole, getReadModel, dispatch, readRecord } =
        yield* makeQuitResumeAuthFixture;
      const confirmationId = "owner-quit";
      yield* forRole("owner", prepare({ ...quitResumeRequest, confirmationId }));
      const before = yield* readRecord;
      getReadModel.mockClear();
      const attempt = forRole(
        "client",
        operation === "prepare"
          ? prepare(quitResumeRequest).pipe(Effect.asVoid)
          : cancel({ confirmationId }).pipe(Effect.asVoid),
      );
      const denied = yield* Effect.exit(attempt);
      assert.deepEqual(yield* readRecord, before);
      assert.equal(getReadModel.mock.calls.length, 0);
      assert.equal(dispatch.mock.calls.length, 0);
      assert.equal(denied._tag, "Failure");
      if (denied._tag === "Failure")
        assert.match(Cause.pretty(denied.cause), /Owner authorization/);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the owner quit resume RPCs compatible with legacy prepare requests", () =>
  Effect.gen(function* () {
    const { prepare, cancel, forRole, readRecord } = yield* makeQuitResumeAuthFixture;
    const legacy = yield* forRole("owner", prepare(quitResumeRequest));
    assert.deepEqual(legacy.recordedThreadIds, []);
    assert.notProperty(JSON.parse(yield* readRecord), "confirmationId");

    const confirmationId = "owner-quit";
    yield* forRole("owner", prepare({ ...quitResumeRequest, confirmationId }));
    assert.deepEqual(yield* forRole("owner", cancel({ confirmationId })), { canceled: true });
    assert.propertyVal(JSON.parse(yield* readRecord), "canceled", true);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reserves provider account labels for owner sessions", () =>
  Effect.gen(function* () {
    const readiness = {
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      status: "ready",
      available: true,
      authStatus: "authenticated",
      authType: "max",
      checkedAt: "2026-04-15T10:00:00.000Z",
    } satisfies ServerProviderStatus;
    const status = { ...readiness, accountEmail: "work@example.com", accountOrganization: "Org" };
    const project = projectProviderStatusesForWsSession([status]);

    assert.deepEqual(yield* project.pipe(Effect.provideService(CurrentWsSessionRole, "owner")), [
      status,
    ]);
    assert.deepEqual(yield* project.pipe(Effect.provideService(CurrentWsSessionRole, "client")), [
      readiness,
    ]);
    assert.deepEqual(yield* project, [readiness]);
  }),
);

it.effect(
  "requires positive local-token proof when a paid policy is known, even with a browser cookie",
  () =>
    Effect.gen(function* () {
      const remoteSessions = new RemoteSessionRegistry();
      remoteSessions.setRemoteBillingEnforced(true);
      const authenticateWebSocketUpgrade = vi.fn(() =>
        Effect.fail(new AuthError({ message: "Remote authorization unavailable.", status: 503 })),
      );
      const config = { host: "127.0.0.1", authToken: "desktop-secret", publicUrl: undefined };
      const input = {
        config,
        remoteSessions,
        legacyToken: "desktop-secret",
        request: {
          headers: {},
          cookies: { synara_session: "stale-browser-session" },
          url: new URL("http://127.0.0.1/ws?token=desktop-secret"),
        },
        serverAuth: { authenticateWebSocketUpgrade },
      };
      assert.equal(yield* authenticateRpcWebSocketUpgrade(input), null);
      assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 0);

      for (const invalid of [
        { config: { ...config, authToken: undefined }, legacyToken: null },
        { config: { ...config, authToken: "" }, legacyToken: "" },
        { config, legacyToken: "different" },
        { config: { ...config, host: "0.0.0.0" }, legacyToken: "desktop-secret" },
        {
          config: { ...config, publicUrl: new URL("https://public.example.test") },
          legacyToken: "desktop-secret",
        },
      ]) {
        const error = yield* authenticateRpcWebSocketUpgrade({ ...input, ...invalid }).pipe(
          Effect.flip,
        );
        assert.equal(error.status, 503);
      }
      assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 5);
    }),
);

it.effect("rejects an unauthorized websocket upgrade on a non-loopback bind", () =>
  Effect.gen(function* () {
    const authenticateWebSocketUpgrade = vi.fn(() =>
      Effect.fail(
        new AuthError({
          message: "Authentication required.",
          status: 401,
        }),
      ),
    );

    const error = yield* authenticateRpcWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "0.0.0.0", authToken: "remote-secret", publicUrl: undefined },
      legacyToken: null,
      request: {
        headers: {},
        cookies: {},
        url: new URL("http://192.168.1.50:3773/ws"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    }).pipe(Effect.flip);

    assert.equal(error.status, 401);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 1);
  }),
);

it.effect("does not accept a legacy query token on a non-loopback bind", () =>
  Effect.gen(function* () {
    const authenticateWebSocketUpgrade = vi.fn(() =>
      Effect.fail(
        new AuthError({
          message: "Authentication required.",
          status: 401,
        }),
      ),
    );

    const error = yield* authenticateRpcWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "192.168.1.50", authToken: "remote-secret", publicUrl: undefined },
      legacyToken: "remote-secret",
      request: {
        headers: {},
        cookies: {},
        url: new URL("http://192.168.1.50:3773/ws?token=remote-secret"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    }).pipe(Effect.flip);

    assert.equal(error.status, 401);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 1);
  }),
);

it.effect("accepts an authenticated session on a non-loopback bind", () =>
  Effect.gen(function* () {
    const authenticatedSession = {
      sessionId: "remote-session" as never,
      subject: "owner-bootstrap",
      method: "browser-session-cookie" as const,
      role: "owner" as const,
    };
    const authenticateWebSocketUpgrade = vi.fn(() => Effect.succeed(authenticatedSession));

    const session = yield* authenticateRpcWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "0.0.0.0", authToken: "remote-secret", publicUrl: undefined },
      legacyToken: "remote-secret",
      request: {
        headers: {},
        cookies: { "synara-session": "paired-session-credential" },
        url: new URL("http://192.168.1.50:3773/ws?token=remote-secret"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    });

    assert.equal(session, authenticatedSession);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 1);
  }),
);

it.effect("preserves the legacy query token for loopback desktop sessions", () =>
  Effect.gen(function* () {
    const authenticateWebSocketUpgrade = vi.fn(() =>
      Effect.fail(new AuthError({ message: "Unexpected authentication call.", status: 500 })),
    );

    const session = yield* authenticateRpcWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "127.0.0.1", authToken: "desktop-secret", publicUrl: undefined },
      legacyToken: "desktop-secret",
      request: {
        headers: {},
        cookies: {},
        url: new URL("http://127.0.0.1:3773/ws?token=desktop-secret"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    });

    assert.equal(session, null);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 0);
  }),
);

it.effect("preserves the legacy loopback token on the device frame socket", () =>
  Effect.gen(function* () {
    const authenticateWebSocketUpgrade = vi.fn(() =>
      Effect.fail(new AuthError({ message: "Unexpected authentication call.", status: 500 })),
    );

    const authorized = yield* authorizeDeviceFrameWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "127.0.0.1", authToken: "desktop-secret", publicUrl: undefined },
      legacyToken: "desktop-secret",
      request: {
        headers: {},
        cookies: {},
        url: new URL("http://127.0.0.1:3773/ws/device-frames?token=desktop-secret&udid=device-1"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    });

    assert.isTrue(authorized);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 0);
  }),
);

it.effect("rejects an invalid legacy token on a remotely exposed device frame socket", () =>
  Effect.gen(function* () {
    const authenticateWebSocketUpgrade = vi.fn(() =>
      Effect.fail(new AuthError({ message: "Authentication required.", status: 401 })),
    );

    const authorized = yield* authorizeDeviceFrameWebSocketUpgrade({
      remoteSessions: new RemoteSessionRegistry(),
      config: { host: "0.0.0.0", authToken: "remote-secret", publicUrl: undefined },
      legacyToken: "wrong-secret",
      request: {
        headers: {},
        cookies: {},
        url: new URL("http://192.168.1.50:3773/ws/device-frames?token=wrong-secret&udid=device-1"),
      },
      serverAuth: { authenticateWebSocketUpgrade },
    });

    assert.isFalse(authorized);
    assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 1);
  }),
);

it.effect(
  "disables the legacy loopback query token when an HTTPS public origin is configured",
  () =>
    Effect.gen(function* () {
      const authenticatedSession = {
        sessionId: "proxy-session" as never,
        subject: "owner-bootstrap",
        method: "browser-session-cookie" as const,
        role: "owner" as const,
      };
      const authenticateWebSocketUpgrade = vi.fn(() => Effect.succeed(authenticatedSession));

      const session = yield* authenticateRpcWebSocketUpgrade({
        remoteSessions: new RemoteSessionRegistry(),
        config: {
          host: "127.0.0.1",
          authToken: "proxy-secret",
          publicUrl: new URL("https://synara.example.test/"),
        },
        legacyToken: "proxy-secret",
        request: {
          headers: {},
          cookies: { "synara-session": "paired-session-credential" },
          url: new URL("http://127.0.0.1:3773/ws?token=proxy-secret"),
        },
        serverAuth: { authenticateWebSocketUpgrade },
      });

      assert.equal(session, authenticatedSession);
      assert.equal(authenticateWebSocketUpgrade.mock.calls.length, 1);
    }),
);
