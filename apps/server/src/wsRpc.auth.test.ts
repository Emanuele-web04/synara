import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerProviderStatus, ServerUpdateSettingsInput } from "@synara/contracts";
import { Cause, Effect, FileSystem, Layer } from "effect";
import { vi } from "vitest";

import { AuthError } from "./auth/Services/ServerAuth";
import { ServerConfig } from "./config";
import { RemoteSessionRegistry } from "./remoteSessions/sessionRegistry";
import { ServerSettingsLive, ServerSettingsService } from "./serverSettings";
import { CurrentWsSessionRole, type WsSessionRole } from "./wsConnectionSessions";
import { projectProviderStatusesForWsSession } from "./wsOwnerOnly";
import {
  authenticateRpcWebSocketUpgrade,
  authorizeDeviceFrameWebSocketUpgrade,
  canManageExternalMcp,
  updateServerSettingsForWsSession,
} from "./wsRpc";

it("reserves external MCP management for owner sessions", () => {
  assert.isTrue(canManageExternalMcp("owner"));
  assert.isFalse(canManageExternalMcp("client"));
});

const settingsAuthEnvironment = Layer.merge(
  NodeServices.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "synara-settings-auth-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);
const settingsAuthLayer = Layer.merge(
  settingsAuthEnvironment,
  ServerSettingsLive.pipe(Layer.provide(settingsAuthEnvironment)),
);

it.effect.each([true, false] as const)(
  "keeps persisted worktree pruning owner-only when setting it to %s",
  (pruneAfterMerge) =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* serverSettings.start;
      const update = (role: WsSessionRole, input: ServerUpdateSettingsInput) =>
        updateServerSettingsForWsSession(serverSettings, input).pipe(
          Effect.provideService(CurrentWsSessionRole, role),
        );

      yield* update("owner", {
        worktrees: { pruneAfterMerge: !pruneAfterMerge },
        enableAssistantStreaming: false,
      });
      const before = yield* fs.readFileString(settingsPath);
      const patch = { worktrees: { pruneAfterMerge }, enableAssistantStreaming: true };
      const denied = yield* update("client", patch).pipe(Effect.exit);
      assert.equal(yield* fs.readFileString(settingsPath), before);
      assert.equal((yield* serverSettings.getSettings).worktrees.pruneAfterMerge, !pruneAfterMerge);
      assert.equal(denied._tag, "Failure");
      if (denied._tag === "Failure")
        assert.match(Cause.pretty(denied.cause), /Owner authorization/);

      const ordinary = yield* update("client", { worktrees: {}, enableAssistantStreaming: true });
      assert.equal(ordinary.enableAssistantStreaming, true);
      assert.equal(ordinary.worktrees.pruneAfterMerge, !pruneAfterMerge);

      const approved = yield* update("owner", patch);
      assert.equal(approved.worktrees.pruneAfterMerge, pruneAfterMerge);
      assert.equal(
        JSON.parse(yield* fs.readFileString(settingsPath)).settings.worktrees.pruneAfterMerge,
        pruneAfterMerge,
      );
    }).pipe(Effect.provide(settingsAuthLayer)),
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
