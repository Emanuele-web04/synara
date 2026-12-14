import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@synara/contracts";
import {
  ATTACHMENT_CANCEL_ROUTE_PATH,
  ATTACHMENT_THUMBNAIL_ROUTE_PATH,
  ATTACHMENT_UPLOAD_ROUTE_PATH,
  LIBRARY_UPLOAD_ROUTE_PATH,
  VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH,
} from "@synara/shared/binaryTransfer";
import { DateTime, Effect, Exit, Layer, Option, Scope } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it, vi } from "vitest";

import { AuthError, ServerAuth, type ServerAuthShape } from "./auth/Services/ServerAuth";
import {
  RemoteSessionRegistry,
  RemoteSessionRegistryService,
} from "./remoteSessions/sessionRegistry";
import { ProjectId } from "@synara/contracts";
import {
  SessionCredentialError,
  SessionCredentialService,
  type SessionCredentialServiceShape,
  type VerifiedSession,
} from "./auth/Services/SessionCredentialService";
import { ServerConfig, type ServerConfigShape } from "./config";
import { GitCore, type GitCoreShape } from "./git/Services/GitCore";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "./orchestration/Services/ProjectionSnapshotQuery";
import { ManagedAttachmentRepositoryLive } from "./persistence/Layers/ManagedAttachments";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import {
  ProjectAgentRepository,
  type ProjectAgentRepositoryShape,
} from "./persistence/Services/ProjectAgentRepository";
import {
  AUTH_JSON_BODY_MAX_BYTES,
  authEffectRouteLayer,
  binaryUploadEffectRouteLayer,
} from "./http";
import {
  ProviderAdapterRegistry,
  type ProviderAdapterRegistryShape,
} from "./provider/Services/ProviderAdapterRegistry";
import { ServerSettingsService } from "./serverSettings";

const currentSessionId = AuthSessionId.makeUnsafe("11111111-1111-4111-8111-111111111111");
const otherSessionId = AuthSessionId.makeUnsafe("22222222-2222-4222-8222-222222222222");

function makeSessionCredentialService(): SessionCredentialServiceShape {
  return {
    cookieName: "synara_session",
  } as SessionCredentialServiceShape;
}

function makeServerAuth(sideEffects: { count: number }): ServerAuthShape {
  const expiresAt = DateTime.toUtc(Effect.runSync(DateTime.now));
  const descriptor = {
    policy: "remote-reachable" as const,
    bootstrapMethods: ["one-time-token" as const],
    sessionMethods: ["browser-session-cookie" as const, "bearer-session-token" as const],
    sessionCookieName: "synara_session",
  };
  const mutate = <A>(value: A) =>
    Effect.sync(() => {
      sideEffects.count += 1;
      return value;
    });
  return {
    getDescriptor: () => Effect.succeed(descriptor),
    getSessionState: () => Effect.succeed({ authenticated: false, auth: descriptor }),
    exchangeBootstrapCredential: () =>
      mutate({
        response: {
          authenticated: true,
          role: "owner",
          sessionMethod: "browser-session-cookie",
          expiresAt,
        },
        sessionToken: "cookie-token",
      }),
    exchangeBootstrapCredentialForBearerSession: () =>
      mutate({
        authenticated: true,
        role: "owner",
        sessionMethod: "bearer-session-token",
        expiresAt,
        sessionToken: "bearer-token",
      }),
    issuePairingCredential: () =>
      mutate({ id: "pairing-id", credential: "PAIRINGTOKEN", expiresAt }),
    listPairingLinks: () => Effect.succeed([]),
    revokePairingLink: () => mutate(true),
    listClientSessions: () => Effect.succeed([]),
    revokeClientSession: () => mutate(true),
    revokeOtherClientSessions: () => mutate(1),
    logoutSession: () => mutate(true),
    authenticateHttpRequest: (request) => {
      const bearer = request.headers.authorization === "Bearer bearer-token";
      const cookie = request.cookies.synara_session === "cookie-token";
      if (!bearer && !cookie) {
        return Effect.fail(new AuthError({ message: "Authentication required.", status: 401 }));
      }
      return Effect.succeed({
        sessionId: currentSessionId,
        subject: "owner",
        method: bearer ? "bearer-session-token" : "browser-session-cookie",
        role: "owner",
        expiresAt,
        credentialSource: bearer ? "bearer" : "cookie",
      });
    },
    authenticateWebSocketUpgrade: () =>
      Effect.fail(new AuthError({ message: "Not used in auth route tests.", status: 401 })),
    issueWebSocketToken: () => mutate({ token: "ws-token", expiresAt }),
    issueStartupPairingUrl: () =>
      Effect.succeed("https://synara.example.test/pair#token=PAIRINGTOKEN"),
  } satisfies ServerAuthShape;
}

async function withAuthEffectServer(
  config: ServerConfigShape,
  serverAuth: ServerAuthShape,
  run: (origin: string) => Promise<void>,
  routeLayer:
    | typeof authEffectRouteLayer
    | typeof binaryUploadEffectRouteLayer = authEffectRouteLayer,
  overrides?: {
    readonly remoteSessions?: RemoteSessionRegistry;
    readonly sessionCredentials?: SessionCredentialServiceShape;
    readonly providerAdapterRegistry?: ProviderAdapterRegistryShape;
    readonly serverSettingsLayer?: Layer.Layer<ServerSettingsService, unknown>;
    readonly projectAgentRepository?: ProjectAgentRepositoryShape;
    readonly snapshotQuery?: ProjectionSnapshotQueryShape;
  },
): Promise<void> {
  const scope = await Effect.runPromise(Scope.make("sequential"));
  let nodeServer: http.Server | null = null;
  try {
    const services = await Effect.runPromise(
      Layer.buildWithScope(
        Layer.mergeAll(
          Layer.succeed(ServerConfig, config),
          Layer.succeed(ServerAuth, serverAuth),
          Layer.succeed(
            RemoteSessionRegistryService,
            overrides?.remoteSessions ?? new RemoteSessionRegistry(),
          ),
          Layer.succeed(
            SessionCredentialService,
            overrides?.sessionCredentials ?? makeSessionCredentialService(),
          ),
          Layer.succeed(
            ProviderAdapterRegistry,
            overrides?.providerAdapterRegistry ?? {
              getByProvider: () => Effect.die("voice adapter not used in this test"),
              listProviders: () => Effect.succeed([]),
            },
          ),
          overrides?.serverSettingsLayer ?? ServerSettingsService.layerTest(),
          Layer.succeed(GitCore, {
            execute: () => Effect.die("git is not used in this test"),
          } as unknown as GitCoreShape),
          Layer.succeed(
            ProjectAgentRepository,
            overrides?.projectAgentRepository ??
              ({
                getConfig: () => Effect.die("project agent repository is not used in this test"),
              } as unknown as ProjectAgentRepositoryShape),
          ),
          Layer.succeed(
            ProjectionSnapshotQuery,
            overrides?.snapshotQuery ??
              ({
                getProjectShellById: () =>
                  Effect.die("projection snapshot query is not used in this test"),
              } as unknown as ProjectionSnapshotQueryShape),
          ),
          ManagedAttachmentRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
          NodeServices.layer,
        ),
        scope,
      ),
    );
    await Effect.runPromise(
      Scope.provide(
        Effect.gen(function* () {
          const httpServer = yield* NodeHttpServer.make(
            () => {
              nodeServer = http.createServer();
              return nodeServer;
            },
            { port: 0, host: "127.0.0.1" },
          );
          if (routeLayer === authEffectRouteLayer) {
            yield* httpServer.serve(yield* HttpRouter.toHttpEffect(authEffectRouteLayer));
          } else {
            yield* httpServer.serve(yield* HttpRouter.toHttpEffect(binaryUploadEffectRouteLayer));
          }
        }).pipe(Effect.provideServices(services)),
        scope,
      ),
    );
    const address = (nodeServer as http.Server | null)?.address();
    if (!address || typeof address !== "object") throw new Error("Expected server address");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    // Close waits for fetch's keep-alive sockets (~4 s) otherwise.
    (nodeServer as http.Server | null)?.closeAllConnections();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

const mutationRoutes: ReadonlyArray<{ readonly path: string; readonly body?: unknown }> = [
  { path: "/api/auth/ws-token" },
  { path: "/api/auth/pairing-token" },
  { path: "/api/auth/pairing-links/revoke", body: { id: "pairing-id" } },
  { path: "/api/auth/clients/revoke", body: { sessionId: otherSessionId } },
  { path: "/api/auth/clients/revoke-others" },
  { path: "/api/auth/logout" },
] as const;

function mutationRequest(input: {
  readonly origin?: string;
  readonly credential: "bearer" | "cookie";
  readonly body?: unknown;
}): RequestInit {
  return {
    method: "POST",
    headers: {
      ...(input.origin === undefined ? {} : { Origin: input.origin }),
      ...(input.credential === "bearer"
        ? { Authorization: "Bearer bearer-token" }
        : { Cookie: "synara_session=cookie-token" }),
      ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
  };
}

describe("authEffectRouteLayer", () => {
  it.each([false, true])(
    "preserves positive local upload-token precedence only when paid policy is enabled: %s",
    async (enforced) => {
      const remoteSessions = new RemoteSessionRegistry();
      remoteSessions.setRemoteBillingEnforced(enforced);
      const authenticateHttpRequest = vi.fn(() =>
        Effect.fail(new AuthError({ message: "Remote authorization unavailable.", status: 503 })),
      );
      const config = {
        host: "127.0.0.1",
        authToken: "private-startup-token",
        publicUrl: undefined,
      } as ServerConfigShape;
      await withAuthEffectServer(
        config,
        { ...makeServerAuth({ count: 0 }), authenticateHttpRequest },
        async (serverOrigin) => {
          const response = await fetch(
            `${serverOrigin}${ATTACHMENT_UPLOAD_ROUTE_PATH}?token=private-startup-token`,
            {
              method: "POST",
              headers: { Authorization: "Bearer stale-renderer-session" },
            },
          );
          expect(response.status).toBe(enforced ? 400 : 503);
          expect(await response.json()).toEqual({
            error: enforced
              ? "Attachment upload metadata is invalid."
              : "Remote authorization unavailable.",
          });
          expect(authenticateHttpRequest).toHaveBeenCalledTimes(enforced ? 0 : 1);
        },
        binaryUploadEffectRouteLayer,
        { remoteSessions },
      );
    },
  );

  it("rejects declared and chunked oversized bootstrap JSON before auth exchange", async () => {
    const sideEffects = { count: 0 };
    const config = { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape;
    await withAuthEffectServer(config, makeServerAuth(sideEffects), async (serverOrigin) => {
      const oversizedBody = JSON.stringify({
        credential: "x".repeat(AUTH_JSON_BODY_MAX_BYTES),
      });
      const declaredResponse = await fetch(`${serverOrigin}/api/auth/bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversizedBody,
      });
      expect(declaredResponse.status).toBe(413);
      expect(sideEffects.count).toBe(0);

      const chunkedStatus = await new Promise<number>((resolve, reject) => {
        const url = new URL("/api/auth/bootstrap", serverOrigin);
        const request = http.request(
          {
            hostname: url.hostname,
            port: url.port,
            path: url.pathname,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Transfer-Encoding": "chunked",
            },
          },
          (response) => {
            response.resume();
            response.once("end", () => resolve(response.statusCode ?? 0));
          },
        );
        request.once("error", reject);
        request.write('{"credential":"');
        request.write("x".repeat(AUTH_JSON_BODY_MAX_BYTES));
        request.end('"}');
      });
      expect(chunkedStatus).toBe(413);
      expect(sideEffects.count).toBe(0);

      const malformedResponse = await fetch(`${serverOrigin}/api/auth/bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      expect(malformedResponse.status).toBe(400);

      const validResponse = await fetch(`${serverOrigin}/api/auth/bootstrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: "PAIRINGTOKEN" }),
      });
      expect(validResponse.status).toBe(200);
      expect(sideEffects.count).toBe(1);
    });
  });

  it("expires only legacy desktop cookies authenticated by this install", async () => {
    const sideEffects = { count: 0 };
    const config = {
      mode: "desktop",
      host: "127.0.0.1",
      publicUrl: undefined,
    } as ServerConfigShape;
    const verify = vi.fn((token: string) =>
      token === "own-legacy"
        ? Effect.succeed({ method: "browser-session-cookie" } as VerifiedSession)
        : Effect.fail(new SessionCredentialError({ message: "Invalid signer" })),
    );
    await withAuthEffectServer(
      config,
      makeServerAuth(sideEffects),
      async (serverOrigin) => {
        const response = await fetch(`${serverOrigin}/api/auth/bootstrap`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: [
              "synara_session_51423=own-legacy",
              "synara_session_52354=other-legacy",
              "synara_session_beta=beta",
              "synara_session=web",
            ].join("; "),
          },
          body: JSON.stringify({ credential: "PAIRINGTOKEN" }),
        });

        expect(response.status).toBe(200);
        const setCookies = response.headers.getSetCookie();
        expect(setCookies).toHaveLength(2);
        const expired = setCookies.filter((value) => value.includes("Max-Age=0"));
        expect(expired.map((value) => value.split("=")[0])).toEqual(["synara_session_51423"]);
        expect(setCookies.find((value) => value.startsWith("synara_session_synara="))).toContain(
          "cookie-token",
        );
        expect(verify.mock.calls).toEqual([["own-legacy"], ["other-legacy"]]);
        expect(sideEffects.count).toBe(1);
      },
      authEffectRouteLayer,
      {
        sessionCredentials: {
          ...makeSessionCredentialService(),
          cookieName: "synara_session_synara",
          verify,
        },
      },
    );
  });

  it("rejects every cookie-authenticated mutation without a trusted origin", async () => {
    const sideEffects = { count: 0 };
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
    } as ServerConfigShape;
    await withAuthEffectServer(config, makeServerAuth(sideEffects), async (serverOrigin) => {
      for (const route of mutationRoutes) {
        for (const origin of [
          undefined,
          "null",
          "not a url",
          "https://evil.example.test",
          "https://cross-site.invalid",
        ]) {
          const response = await fetch(
            `${serverOrigin}${route.path}`,
            mutationRequest({
              ...(origin === undefined ? {} : { origin }),
              credential: "cookie",
              ...(route.body === undefined ? {} : { body: route.body }),
            }),
          );
          expect(response.status, `${route.path} with ${String(origin)}`).toBe(403);
        }
        for (const origin of [
          "null",
          "not a url",
          "https://evil.example.test",
          "https://cross-site.invalid",
        ]) {
          const response = await fetch(
            `${serverOrigin}${route.path}`,
            mutationRequest({
              origin,
              credential: "bearer",
              ...(route.body === undefined ? {} : { body: route.body }),
            }),
          );
          expect(response.status, `${route.path} bearer with ${origin}`).toBe(403);
        }
      }
      expect(sideEffects.count).toBe(0);
    });
  });

  it("allows trusted-origin cookies and originless explicit bearer credentials", async () => {
    const sideEffects = { count: 0 };
    const config = { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape;
    await withAuthEffectServer(config, makeServerAuth(sideEffects), async (serverOrigin) => {
      for (const route of mutationRoutes) {
        const body = route.body === undefined ? {} : { body: route.body };
        const cookieResponse = await fetch(
          `${serverOrigin}${route.path}`,
          mutationRequest({ origin: serverOrigin, credential: "cookie", ...body }),
        );
        expect(cookieResponse.status, `${route.path} cookie`).toBe(200);

        const bearerResponse = await fetch(
          `${serverOrigin}${route.path}`,
          mutationRequest({ credential: "bearer", ...body }),
        );
        expect(bearerResponse.status, `${route.path} bearer`).toBe(200);
      }
      expect(sideEffects.count).toBe(mutationRoutes.length * 2);
    });
  });

  it("logs out either role and clears the exact cookie with secure public-mode attributes", async () => {
    const sideEffects = { count: 0 };
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
    } as ServerConfigShape;
    await withAuthEffectServer(config, makeServerAuth(sideEffects), async (serverOrigin) => {
      const response = await fetch(
        `${serverOrigin}/api/auth/logout`,
        mutationRequest({
          origin: "https://synara.example.test",
          credential: "cookie",
        }),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ revoked: true });
      const cookie = response.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("synara_session=");
      expect(cookie).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Secure");
      expect(sideEffects.count).toBe(1);
    });
  });
});

const VOICE_WAV_FIXTURE = Uint8Array.from(
  Buffer.from(
    "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000",
    "hex",
  ),
);

describe("binaryUploadEffectRouteLayer", () => {
  it.each([
    { origin: "synara-remote://app", authorized: true, status: 500 },
    { origin: "synara-remote://app", authorized: true, status: 400 },
    { origin: "synara-remote://app", authorized: false, status: 401 },
    { origin: "https://untrusted.example.test", authorized: true, status: 403 },
  ])(
    "preserves trusted CORS on failed uploads: $origin / $status",
    async ({ origin, authorized, status }) => {
      const transcribeVoice = vi.fn(() => Effect.fail(new Error("Transcription unavailable.")));
      await withAuthEffectServer(
        {
          host: "0.0.0.0",
          publicUrl: new URL("https://synara.example.test/"),
        } as ServerConfigShape,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const params = new URLSearchParams({
            provider: "codex",
            cwd: "/tmp/project",
            mimeType: "audio/wav",
            sampleRateHz: "24000",
            durationMs: "250",
          });
          const response = await fetch(
            `${serverOrigin}${VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH}?${params}`,
            {
              method: "POST",
              headers: {
                Origin: origin,
                ...(authorized ? { Authorization: "Bearer bearer-token" } : {}),
              },
              body: status === 400 ? Uint8Array.from([1]) : VOICE_WAV_FIXTURE,
            },
          );
          expect(response.status).toBe(status);
          expect(response.headers.get("access-control-allow-origin")).toBe(
            status === 403 ? null : origin,
          );
          expect(response.headers.get("access-control-allow-credentials")).toBe(
            status === 403 ? null : "true",
          );
          if (status === 500) {
            await expect(response.json()).resolves.toEqual({ error: "Transcription unavailable." });
            expect(transcribeVoice).toHaveBeenCalledOnce();
          } else {
            expect(transcribeVoice).not.toHaveBeenCalled();
          }
        },
        binaryUploadEffectRouteLayer,
        {
          providerAdapterRegistry: {
            getByProvider: () => Effect.succeed({ provider: "codex", transcribeVoice } as never),
            listProviders: () => Effect.succeed(["codex"]),
          },
          serverSettingsLayer: ServerSettingsService.layerTest({ voice: { engine: "cloud" } }),
        },
      );
    },
  );

  it("routes voice uploads through the requested provider instance", async () => {
    const transcribeVoice = vi.fn(() => Effect.succeed({ text: "hello from work" }));
    await withAuthEffectServer(
      { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape,
      makeServerAuth({ count: 0 }),
      async (serverOrigin) => {
        const params = new URLSearchParams({
          provider: "codex",
          providerInstanceId: "codex_work",
          cwd: "/tmp/project",
          mimeType: "audio/wav",
          sampleRateHz: "24000",
          durationMs: "250",
        });
        const response = await fetch(
          `${serverOrigin}${VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH}?${params.toString()}`,
          {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: VOICE_WAV_FIXTURE,
          },
        );

        expect(response.status).toBe(200);
        // Cloud was chosen, so no fallback happened and no fallbackReason is added.
        await expect(response.json()).resolves.toEqual({ text: "hello from work" });
        expect(transcribeVoice).toHaveBeenCalledWith(
          expect.objectContaining({
            provider: "codex",
            providerInstanceId: "codex_work",
            providerOptions: {
              codex: {
                accountId: "codex_work",
                homePath: "/tmp/codex-work",
                environment: { OPENAI_API_KEY: "work-secret" },
              },
            },
          }),
        );
      },
      binaryUploadEffectRouteLayer,
      {
        providerAdapterRegistry: {
          getByProvider: () => Effect.succeed({ provider: "codex", transcribeVoice } as never),
          listProviders: () => Effect.succeed(["codex"]),
        },
        serverSettingsLayer: ServerSettingsService.layerTest({
          // Dictation tries on-device first; "cloud" states this contract
          // explicitly: with cloud chosen the requested provider instance runs.
          voice: { engine: "cloud" },
          providerInstances: {
            codex_work: {
              driver: "codex",
              enabled: true,
              environment: [{ name: "OPENAI_API_KEY", value: "work-secret", sensitive: true }],
              config: { homePath: "/tmp/codex-work" },
            },
          },
        }),
      },
    );
  });

  it("labels a cloud result with the on-device fallback that preceded it", async () => {
    const transcribeVoice = vi.fn(() => Effect.succeed({ text: "hello from the cloud" }));
    await withAuthEffectServer(
      { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape,
      makeServerAuth({ count: 0 }),
      async (serverOrigin) => {
        const params = new URLSearchParams({
          provider: "codex",
          cwd: "/tmp/project",
          mimeType: "audio/wav",
          sampleRateHz: "24000",
          durationMs: "250",
        });
        const response = await fetch(
          `${serverOrigin}${VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH}?${params.toString()}`,
          {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: VOICE_WAV_FIXTURE,
          },
        );

        expect(response.status).toBe(200);
        // No on-device engine exists in this environment, so the opt-in mode falls
        // back and the client is told why instead of believing it was local.
        const body = (await response.json()) as { text: string; fallbackReason?: string };
        expect(body.text).toBe("hello from the cloud");
        expect(body.fallbackReason).toMatch(/^on-device-/u);
        expect(transcribeVoice).toHaveBeenCalledTimes(1);
      },
      binaryUploadEffectRouteLayer,
      {
        providerAdapterRegistry: {
          getByProvider: () => Effect.succeed({ provider: "codex", transcribeVoice } as never),
          listProviders: () => Effect.succeed(["codex"]),
        },
        serverSettingsLayer: ServerSettingsService.layerTest({
          voice: { engine: "auto-with-cloud-fallback" },
        }),
      },
    );
  });

  it("defaults to local-only and never calls the provider when the helper is absent", async () => {
    const transcribeVoice = vi.fn(() => Effect.succeed({ text: "unexpected" }));
    await withAuthEffectServer(
      { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape,
      makeServerAuth({ count: 0 }),
      async (serverOrigin) => {
        const params = new URLSearchParams({
          provider: "codex",
          cwd: "/tmp/project",
          mimeType: "audio/wav",
          sampleRateHz: "24000",
          durationMs: "250",
        });
        const response = await fetch(
          `${serverOrigin}${VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH}?${params.toString()}`,
          {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: VOICE_WAV_FIXTURE,
          },
        );

        expect(response.status).toBe(409);
        expect(transcribeVoice).not.toHaveBeenCalled();
      },
      binaryUploadEffectRouteLayer,
      {
        providerAdapterRegistry: {
          getByProvider: () => Effect.succeed({ provider: "codex", transcribeVoice } as never),
          listProviders: () => Effect.succeed(["codex"]),
        },
      },
    );
  });

  it("rejects voice uploads before transcription when the provider is disabled", async () => {
    const transcribeVoice = vi.fn(() => Effect.succeed({ text: "unexpected" }));
    await withAuthEffectServer(
      { host: "127.0.0.1", publicUrl: undefined } as ServerConfigShape,
      makeServerAuth({ count: 0 }),
      async (serverOrigin) => {
        const params = new URLSearchParams({
          provider: "codex",
          cwd: "/tmp/project",
          mimeType: "audio/wav",
          sampleRateHz: "24000",
          durationMs: "250",
        });
        const response = await fetch(
          `${serverOrigin}${VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH}?${params.toString()}`,
          {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: VOICE_WAV_FIXTURE,
          },
        );

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toEqual({
          error: "Voice transcription provider instance 'codex' is unavailable.",
        });
        expect(transcribeVoice).not.toHaveBeenCalled();
      },
      binaryUploadEffectRouteLayer,
      {
        providerAdapterRegistry: {
          getByProvider: () => Effect.succeed({ provider: "codex", transcribeVoice } as never),
          listProviders: () => Effect.succeed(["codex"]),
        },
        serverSettingsLayer: ServerSettingsService.layerTest({
          providers: { codex: { enabled: false } },
          voice: { engine: "cloud" },
        }),
      },
    );
  });

  it("allows credentialed Canary attachment upload preflights", async () => {
    const config = {
      host: "127.0.0.1",
      attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), "synara-upload-cors-")),
    } as ServerConfigShape;
    try {
      await withAuthEffectServer(
        config,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const response = await fetch(`${serverOrigin}${ATTACHMENT_UPLOAD_ROUTE_PATH}`, {
            method: "OPTIONS",
            headers: {
              Origin: "synara-canary://app",
              "Access-Control-Request-Method": "POST",
              "Access-Control-Request-Headers": "content-type",
            },
          });

          expect(response.status).toBe(204);
          expect(response.headers.get("access-control-allow-origin")).toBe("synara-canary://app");
          expect(response.headers.get("access-control-allow-credentials")).toBe("true");
          expect(response.headers.get("access-control-allow-methods")).toContain("POST");
          expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
            "content-type",
          );
        },
        binaryUploadEffectRouteLayer,
      );
    } finally {
      fs.rmSync(config.attachmentsDir, { recursive: true, force: true });
    }
  });

  it("rejects ambient cookie uploads without an origin and accepts explicit bearer auth", async () => {
    const attachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-upload-route-"));
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
      attachmentsDir,
    } as ServerConfigShape;
    try {
      await withAuthEffectServer(
        config,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const params = new URLSearchParams({
            type: "image",
            threadId: "thread-1",
            name: "screen.png",
            mimeType: "image/png",
          });
          const url = `${serverOrigin}${ATTACHMENT_UPLOAD_ROUTE_PATH}?${params.toString()}`;
          const cookieResponse = await fetch(url, {
            method: "POST",
            headers: { Cookie: "synara_session=cookie-token" },
            body: Uint8Array.from([1]),
          });
          expect(cookieResponse.status).toBe(403);
          expect(fs.readdirSync(attachmentsDir)).toEqual([]);

          const oversizedStatus = await new Promise<number>((resolve, reject) => {
            const target = new URL(url);
            const request = http.request(
              {
                hostname: target.hostname,
                port: target.port,
                path: `${target.pathname}${target.search}`,
                method: "POST",
                headers: {
                  Authorization: "Bearer bearer-token",
                  "Content-Length": String(10 * 1024 * 1024 + 1),
                },
              },
              (response) => {
                response.resume();
                response.once("end", () => resolve(response.statusCode ?? 0));
              },
            );
            request.once("error", reject);
            request.end();
          });
          expect(oversizedStatus).toBe(413);
          expect(fs.readdirSync(attachmentsDir)).toEqual([]);

          const bearerResponse = await fetch(url, {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: Uint8Array.from([1]),
          });
          const bearerPayload = (await bearerResponse.json()) as {
            readonly error?: unknown;
            readonly id?: unknown;
          };
          expect(bearerResponse.status, JSON.stringify(bearerPayload)).toBe(201);
          expect(bearerPayload).toEqual(expect.objectContaining({ type: "image", sizeBytes: 1 }));
          expect(
            fs
              .readdirSync(path.join(attachmentsDir, "objects"), { recursive: true })
              .some((entry) => String(entry).endsWith(`${String(bearerPayload.id)}.png`)),
          ).toBe(true);
          expect(fs.readdirSync(path.join(attachmentsDir, ".staging"))).toEqual([]);

          const cancel = () =>
            fetch(`${serverOrigin}${ATTACHMENT_CANCEL_ROUTE_PATH}`, {
              method: "POST",
              headers: {
                Authorization: "Bearer bearer-token",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ attachmentId: bearerPayload.id }),
            });
          expect((await cancel()).status).toBe(200);
          expect((await cancel()).status).toBe(200);
        },
        binaryUploadEffectRouteLayer,
      );
    } finally {
      fs.rmSync(attachmentsDir, { recursive: true, force: true });
    }
  });

  it("stores an uploaded image's thumbnail beside it and rejects non-image bytes", async () => {
    const attachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-thumbnail-route-"));
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
      attachmentsDir,
    } as ServerConfigShape;
    try {
      await withAuthEffectServer(
        config,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const authorization = { Authorization: "Bearer bearer-token" };
          const uploadParams = new URLSearchParams({
            type: "image",
            threadId: "thread-1",
            name: "screen.png",
            mimeType: "image/png",
          });
          const upload = await fetch(
            `${serverOrigin}${ATTACHMENT_UPLOAD_ROUTE_PATH}?${uploadParams}`,
            { method: "POST", headers: authorization, body: Uint8Array.from([1, 2, 3]) },
          );
          const { id } = (await upload.json()) as { readonly id: string };
          const thumbnailUrl = `${serverOrigin}${ATTACHMENT_THUMBNAIL_ROUTE_PATH}?${new URLSearchParams(
            { threadId: "thread-1", attachmentId: id },
          )}`;

          const rejected = await fetch(thumbnailUrl, {
            method: "POST",
            headers: authorization,
            body: Buffer.from("<svg/>"),
          });
          expect(rejected.status).toBe(415);

          const stored = await fetch(thumbnailUrl, {
            method: "POST",
            headers: authorization,
            body: Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
          });
          expect(stored.status).toBe(204);
          const objectFiles = fs
            .readdirSync(path.join(attachmentsDir, "objects"), { recursive: true })
            .map(String);
          expect(objectFiles.some((entry) => entry.endsWith(`${id}.png.thumb`))).toBe(true);
          expect(fs.readdirSync(path.join(attachmentsDir, ".staging"))).toEqual([]);
        },
        binaryUploadEffectRouteLayer,
      );
    } finally {
      fs.rmSync(attachmentsDir, { recursive: true, force: true });
    }
  });

  it("rejects unauthenticated library uploads and oversized declared bodies", async () => {
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
      stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "synara-library-upload-")),
    } as ServerConfigShape;
    try {
      await withAuthEffectServer(
        config,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const params = new URLSearchParams({
            projectId: "group-1",
            name: "note.md",
            mimeType: "text/markdown",
          });
          const url = `${serverOrigin}${LIBRARY_UPLOAD_ROUTE_PATH}?${params.toString()}`;

          const unauthenticatedResponse = await fetch(url, {
            method: "POST",
            body: Uint8Array.from([1]),
          });
          expect(unauthenticatedResponse.status).toBe(401);

          // Cookie-auth without a trusted origin is rejected before the body
          // is read, same as the attachment upload path.
          const cookieResponse = await fetch(url, {
            method: "POST",
            headers: { Cookie: "synara_session=cookie-token" },
            body: Uint8Array.from([1]),
          });
          expect(cookieResponse.status).toBe(403);

          const oversizedStatus = await new Promise<number>((resolve, reject) => {
            const target = new URL(url);
            const request = http.request(
              {
                hostname: target.hostname,
                port: target.port,
                path: `${target.pathname}${target.search}`,
                method: "POST",
                headers: {
                  Authorization: "Bearer bearer-token",
                  "Content-Length": String(25 * 1024 * 1024 + 1),
                },
              },
              (response) => {
                response.resume();
                response.once("end", () => resolve(response.statusCode ?? 0));
              },
            );
            request.once("error", reject);
            request.end();
          });
          expect(oversizedStatus).toBe(413);

          const missingMetadata = await fetch(`${serverOrigin}${LIBRARY_UPLOAD_ROUTE_PATH}`, {
            method: "POST",
            headers: { Authorization: "Bearer bearer-token" },
            body: Uint8Array.from([1]),
          });
          expect(missingMetadata.status).toBe(400);
        },
        binaryUploadEffectRouteLayer,
      );
    } finally {
      fs.rmSync(config.stateDir, { recursive: true, force: true });
    }
  });

  it("rejects a name containing a slash and keeps CORS headers on error responses", async () => {
    const groupsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synara-library-groups-"));
    const config = {
      host: "0.0.0.0",
      publicUrl: new URL("https://synara.example.test/"),
      stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "synara-library-upload-")),
      groupsWorkspaceRoot: groupsRoot,
      studioWorkspaceRoot: groupsRoot,
    } as ServerConfigShape;
    const projectId = ProjectId.makeUnsafe("group-1");
    const shell = {
      id: projectId,
      kind: "group" as const,
      title: "Alpha",
      workspaceRoot: `${groupsRoot}/alpha`,
      defaultModelSelection: null,
      scripts: [],
      isPinned: false,
      spaceId: null,
      createdAt: "2026-09-20T00:00:00.000Z",
      updatedAt: "2026-09-20T00:00:00.000Z",
      deletedAt: null,
    };
    try {
      await withAuthEffectServer(
        config,
        makeServerAuth({ count: 0 }),
        async (serverOrigin) => {
          const params = new URLSearchParams({ projectId, name: "nested/note.md" });
          const response = await fetch(
            `${serverOrigin}${LIBRARY_UPLOAD_ROUTE_PATH}?${params.toString()}`,
            {
              method: "POST",
              headers: {
                Authorization: "Bearer bearer-token",
                Origin: "https://synara.example.test",
              },
              body: Uint8Array.from([1]),
            },
          );
          expect(response.status).toBe(400);
          // Upload errors must keep the trusted-origin CORS headers so the web
          // client can read the rejection instead of a network error.
          expect(response.headers.get("access-control-allow-origin")).toBe(
            "https://synara.example.test",
          );
        },
        binaryUploadEffectRouteLayer,
        {
          projectAgentRepository: {
            getConfig: () => Effect.succeed(Option.none()),
          } as unknown as ProjectAgentRepositoryShape,
          snapshotQuery: {
            getProjectShellById: (id: ProjectId) =>
              Effect.succeed(id === projectId ? Option.some(shell) : Option.none()),
          } as unknown as ProjectionSnapshotQueryShape,
        },
      );
    } finally {
      fs.rmSync(config.stateDir, { recursive: true, force: true });
      fs.rmSync(groupsRoot, { recursive: true, force: true });
    }
  });
});
