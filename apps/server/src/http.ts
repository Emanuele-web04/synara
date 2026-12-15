import { readEventLoopStatus } from "./eventLoopMonitor";
import * as fs from "node:fs/promises";
import nodePath from "node:path";

import Mime from "@effect/platform-node/Mime";
import {
  ATTACHMENT_THUMBNAIL_MAX_BYTES,
  AuthBootstrapInput,
  AuthCreatePairingCredentialInput,
  AuthRevokeClientSessionInput,
  AuthRevokePairingLinkInput,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProviderInstanceId,
  ProviderKind,
  SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES,
  ThreadId,
} from "@synara/contracts";
import {
  ATTACHMENT_CANCEL_ROUTE_PATH,
  ATTACHMENT_THUMBNAIL_ROUTE_PATH,
  ATTACHMENT_UPLOAD_ROUTE_PATH,
  LIBRARY_UPLOAD_ROUTE_PATH,
  ON_DEVICE_VOICE_UPLOAD_ROUTE_PATH,
  VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH,
} from "@synara/shared/binaryTransfer";
import { EDITOR_ICON_ROUTE_PATH } from "@synara/shared/editorIcons";
import { threadExportBlockedReason } from "@synara/shared/threadExport";
import {
  providerStartOptionsFromInstance,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { Cause, DateTime, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import {
  ATTACHMENTS_ROUTE_PREFIX,
  normalizeAttachmentRelativePath,
  resolveAttachmentRelativePath,
} from "./attachmentPaths";
import { INLINE_VISUALS_DIRECTORY } from "./inlineVisualStore";
import { routeVoiceTranscription, transcribeVoiceLocally, withFallbackReason } from "./localVoice";
import { validateBinaryVoiceAudio } from "./voiceTranscription";
import { resolveAttachmentPathById } from "./attachmentStore.ts";
import { authErrorResponse, makeEffectAuthRequest } from "./auth/effectHttp";
import { AuthError, ServerAuth } from "./auth/Services/ServerAuth";
import { SessionCredentialService } from "./auth/Services/SessionCredentialService";
import { deriveAuthClientMetadata, isLegacyDesktopSessionCookieName } from "./auth/utils";
import {
  codexConfiguredHomePathsFromSettings,
  type CodexGeneratedImageHomeCandidate,
  enabledCodexProviderInstanceIdsFromSettings,
} from "./codexGeneratedImages.ts";
import { resolveCodexImportHome } from "./codexHomePaths.ts";
import { ServerConfig, type ServerConfigShape } from "./config";
import { writeFileStringAtomically } from "./atomicWrite";
import { GitCore } from "./git/Services/GitCore";
import { LibraryError } from "./projectAgent/Errors";
import { isGroupCoordinatorHostProject } from "./projectAgent/groupCoordinatorHost";
import { GROUPS_BETA_ONLY_MESSAGE, isServerGroupsEnabled } from "./projectAgent/groupsBetaGate";
import {
  commitLibraryChange,
  pushLibraryIfConfigured,
  withLibraryQueue,
  withLibraryRootLock,
} from "./projectAgent/libraryGit";
import {
  assertLibraryRootLocation,
  ensureLibraryRepo,
  normalizeLibraryRelativePath,
  resolveLibraryRoot,
  resolveLibraryWriteTarget,
} from "./projectAgent/libraryStore";
import { ProjectAgentRepository } from "./persistence/Services/ProjectAgentRepository";
import { resolveCachedEditorIcon } from "./editorAppIcons";
import {
  LOCAL_IMAGE_ROUTE_PATH,
  readVersionedLocalVideo,
  resolveAllowedLocalPreviewFile,
} from "./localImageFiles.ts";
import { resolveScratchWorkspacesRoot } from "./scratchWorkspaces.ts";
import { ProjectFaviconResolver } from "./project/Services/ProjectFaviconResolver";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { ProviderAdapterRegistry } from "./provider/Services/ProviderAdapterRegistry";
import { getEnabledProviderAdapter } from "./provider/enabledProviderAdapter";
import { threadArchiveChunks, threadArchiveFileName } from "./orchestration/exportThreadArchive";
import type { ServerReadiness } from "./server/readiness";
import { ServerSettingsService } from "./serverSettings";
import { isLoopbackHost } from "./startupAccess";
import { decideWithBillingPolicy, isTrustedLocalServerToken } from "./auth/remoteAccess";
import { RemoteSessionRegistryService } from "./remoteSessions/sessionRegistry";
import {
  attachmentPrincipalForSession,
  LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
} from "./managedAttachmentPrincipal";
import {
  persistReservedManagedAttachment,
  reserveManagedAttachmentUpload,
} from "./managedAttachmentStore";
import {
  persistManagedAttachmentThumbnail,
  readManagedAttachmentThumbnail,
} from "./managedAttachmentThumbnails";
import { ManagedAttachmentRepository } from "./persistence/Services/ManagedAttachments";
import { ComputerService } from "./computer/Services/ComputerService";
import {
  authorizeDesktopShutdown,
  DESKTOP_COMPUTER_EMERGENCY_STOP_ROUTE_PATH,
  DESKTOP_SHUTDOWN_ROUTE_PATH,
  type ServerShutdownController,
} from "./serverShutdown";
import { resolveFavicon, tryParseHost } from "./siteFaviconCache";
import {
  ifNoneMatchSatisfies,
  isSidecarRequestPath,
  negotiateStaticEncodingPreference,
  staticCacheControl,
  staticEtag,
} from "./staticAssets";
import {
  isTrustedAppOrigin,
  normalizeCorsOrigin,
  shouldRejectAuthMutationOrigin,
} from "./trustedOrigins";
import {
  VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE,
  voiceUploadAdmissionGate,
} from "./voiceUploadAdmission";

const PROJECT_FAVICON_CACHE_CONTROL = "public, max-age=3600";
const SITE_FAVICON_CACHE_CONTROL_SUCCESS = "public, max-age=86400"; // 24 h
const SITE_FAVICON_CACHE_CONTROL_FALLBACK = "public, max-age=3600"; // 1 h (negative result)
const EDITOR_ICON_CACHE_CONTROL_SUCCESS = "public, max-age=86400"; // 24 h
const SVG_DOCUMENT_SECURITY_HEADERS = {
  "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
  "X-Content-Type-Options": "nosniff",
} as const;
export const AUTH_JSON_BODY_MAX_BYTES = 16 * 1024;
const decodeBootstrapInput = Schema.decodeUnknownEffect(AuthBootstrapInput);
const decodeCreatePairingCredentialInput = Schema.decodeUnknownEffect(
  AuthCreatePairingCredentialInput,
);
const decodeRevokePairingLinkInput = Schema.decodeUnknownEffect(AuthRevokePairingLinkInput);
const decodeRevokeClientSessionInput = Schema.decodeUnknownEffect(AuthRevokeClientSessionInput);

function resolveEditorIconCacheDir(config: ServerConfigShape): string {
  return nodePath.join(config.stateDir, "app-icons");
}

function resolveEditorIconEnv(config: ServerConfigShape): NodeJS.ProcessEnv {
  return { ...process.env, HOME: config.homeDir };
}

interface HttpPayload {
  readonly statusCode: number;
  readonly contentType: string;
  readonly headers?: Record<string, string>;
  readonly body: string | Uint8Array;
}

// Shared by the Effect route and the legacy request listener so editor-icon
// behavior cannot drift between the two HTTP stacks.
const resolveEditorIconHttpPayload = Effect.fn(function* (input: {
  readonly url: URL;
  readonly serverConfig: ServerConfigShape;
  readonly fileSystem: FileSystem.FileSystem;
}) {
  const editorId = input.url.searchParams.get("id");
  if (!editorId) {
    return {
      statusCode: 400,
      contentType: "text/plain",
      body: "Missing id parameter",
    } satisfies HttpPayload;
  }

  const icon = yield* Effect.promise(() =>
    resolveCachedEditorIcon({
      editorId,
      cacheDir: resolveEditorIconCacheDir(input.serverConfig),
      env: resolveEditorIconEnv(input.serverConfig),
    }),
  );
  if (!icon) {
    return {
      statusCode: 404,
      contentType: "text/plain",
      body: "Not Found",
    } satisfies HttpPayload;
  }

  const data = yield* input.fileSystem
    .readFile(icon.path)
    .pipe(Effect.catch(() => Effect.succeed(null)));
  if (!data) {
    return {
      statusCode: 404,
      contentType: "text/plain",
      body: "Not Found",
    } satisfies HttpPayload;
  }

  return {
    statusCode: 200,
    contentType: icon.contentType,
    headers: { "Cache-Control": EDITOR_ICON_CACHE_CONTROL_SUCCESS },
    body: data,
  } satisfies HttpPayload;
});

function toEffectHttpResponse(payload: HttpPayload) {
  if (typeof payload.body === "string") {
    return HttpServerResponse.text(payload.body, {
      status: payload.statusCode,
      contentType: payload.contentType,
      ...(payload.headers ? { headers: payload.headers } : {}),
    });
  }

  return HttpServerResponse.uint8Array(payload.body, {
    status: payload.statusCode,
    contentType: payload.contentType,
    ...(payload.headers ? { headers: payload.headers } : {}),
  });
}

function localPreviewCorsHeaders(input: {
  readonly config: ServerConfigShape;
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly url: URL;
}): Record<string, string> {
  const origin = normalizeCorsOrigin(input.request.headers.origin);
  if (
    !origin ||
    !isTrustedAppOrigin({ origin, requestOrigin: input.url.origin, config: input.config })
  ) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
  };
}

export function makeEffectHttpRouteLayer(
  readiness: ServerReadiness,
  shutdownController: ServerShutdownController,
) {
  return Layer.mergeAll(
    makeHealthEffectRouteLayer(readiness),
    makeDesktopShutdownEffectRouteLayer(shutdownController),
    makeDesktopComputerEmergencyStopRouteLayer(),
    authEffectRouteLayer,
    projectFaviconEffectRouteLayer,
    threadExportEffectRouteLayer,
    siteFaviconEffectRouteLayer,
    editorIconEffectRouteLayer,
    localImageEffectRouteLayer,
    binaryUploadEffectRouteLayer,
    attachmentsEffectRouteLayer,
    staticAndDevEffectRouteLayer,
  );
}

export function makeDesktopShutdownEffectRouteLayer(shutdownController: ServerShutdownController) {
  return HttpRouter.add(
    "POST",
    DESKTOP_SHUTDOWN_ROUTE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig;
      const authorization = authorizeDesktopShutdown({
        config,
        remoteAddress: request.remoteAddress,
        authorization: request.headers.authorization,
      });

      if (!authorization.authorized) {
        return HttpServerResponse.jsonUnsafe(
          { error: authorization.reason === "unavailable" ? "Not Found" : "Unauthorized" },
          {
            status: authorization.status,
            ...(authorization.status === 401
              ? { headers: { "WWW-Authenticate": 'Bearer realm="synara-desktop-shutdown"' } }
              : {}),
          },
        );
      }

      yield* shutdownController.requestStop;
      return HttpServerResponse.jsonUnsafe({ accepted: true }, { status: 202 });
    }),
  );
}

/**
 * The desktop relays physical Escape presses here after its local host latch
 * has already engaged. The manager-side latch is what keeps queued work from
 * dispatching once the desktop side is dead or restarting; both sides fail
 * closed independently rather than trusting a single transport.
 */
export function makeDesktopComputerEmergencyStopRouteLayer() {
  return HttpRouter.add(
    "POST",
    DESKTOP_COMPUTER_EMERGENCY_STOP_ROUTE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig;
      const authorization = authorizeDesktopShutdown({
        config,
        remoteAddress: request.remoteAddress,
        authorization: request.headers.authorization,
      });

      if (!authorization.authorized) {
        return HttpServerResponse.jsonUnsafe(
          { error: authorization.reason === "unavailable" ? "Not Found" : "Unauthorized" },
          {
            status: authorization.status,
            ...(authorization.status === 401
              ? { headers: { "WWW-Authenticate": 'Bearer realm="synara-desktop-emergency-stop"' } }
              : {}),
          },
        );
      }

      const computerService = Option.getOrUndefined(yield* Effect.serviceOption(ComputerService));
      if (!computerService) {
        return HttpServerResponse.jsonUnsafe({ accepted: false }, { status: 404 });
      }

      yield* Effect.promise(() => computerService.manager.emergencyStopInput()).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("desktop computer emergency stop failed", Cause.pretty(cause)),
        ),
      );
      return HttpServerResponse.jsonUnsafe({ accepted: true }, { status: 202 });
    }),
  );
}

export function makeHealthEffectRouteLayer(readiness: ServerReadiness) {
  return HttpRouter.add(
    "GET",
    "/health",
    Effect.gen(function* () {
      const snapshot = yield* readiness.getSnapshot;
      const orchestrationEngine = yield* OrchestrationEngineService;
      const projection = yield* orchestrationEngine.getProjectionCatchUpStatus;
      return HttpServerResponse.jsonUnsafe(
        {
          status: "ok",
          eventLoop: yield* readEventLoopStatus,
          startupReady: snapshot.startupReady,
          pushBusReady: snapshot.pushBusReady,
          keybindingsReady: snapshot.keybindingsReady,
          terminalSubscriptionsReady: snapshot.terminalSubscriptionsReady,
          orchestrationSubscriptionsReady: snapshot.orchestrationSubscriptionsReady,
          // /health is unauthenticated, so only shape-level diagnostics may
          // leave the process. lastFailure carries pretty-printed causes whose
          // schema-decode issues can embed raw event payloads (user prompts);
          // it stays server-side — the log line that recorded the failure is
          // where operators read the detail.
          projection: {
            state: projection.state,
            inFlight: projection.inFlight,
            retryAttempts: projection.retryAttempts,
            hasFailure: projection.lastFailure !== null,
            highWaterSequence: projection.highWaterSequence,
            lagByProjector: projection.lagByProjector,
            missingProjectors: projection.missingProjectors,
          },
        },
        { status: 200 },
      );
    }),
  );
}

const requireAuthenticatedRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* ServerAuth;
  yield* serverAuth.authenticateHttpRequest(makeEffectAuthRequest(request));
});

const requireAuthenticatedMutationRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = HttpServerRequest.toURL(request);
  if (!url) return yield* Effect.fail({ message: "Bad Request", status: 400 as const });
  const config = yield* ServerConfig;
  const serverAuth = yield* ServerAuth;
  const session = yield* serverAuth.authenticateHttpRequest(makeEffectAuthRequest(request));
  if (
    shouldRejectAuthMutationOrigin({
      rawOrigin: request.headers.origin,
      requestOrigin: url.origin,
      config,
      credentialSource: session.credentialSource,
    })
  ) {
    return yield* Effect.fail({
      message: "Trusted request origin required.",
      status: 403 as const,
    });
  }
  return session;
});

function trustedMutationCorsHeaders(input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly url: URL;
  readonly config: ServerConfigShape;
}): Record<string, string> | null {
  const origin = normalizeCorsOrigin(input.request.headers.origin);
  if (!origin) return {};
  if (!isTrustedAppOrigin({ origin, requestOrigin: input.url.origin, config: input.config })) {
    return null;
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

export function isLegacyTokenAuthorized(input: {
  readonly config: ServerConfigShape;
  readonly url: URL;
  readonly remoteBillingEnforced?: boolean;
}): boolean {
  if (input.remoteBillingEnforced)
    return isTrustedLocalServerToken(input.config, input.url.searchParams.get("token"));
  if (!isLoopbackHost(input.config.host) || input.config.publicUrl) {
    return false;
  }
  const legacyToken = input.url.searchParams.get("token");
  return !input.config.authToken || legacyToken === input.config.authToken;
}

/** The live registry is mandatory: default-off compatibility is a policy, not missing DI. */
const isLocalHttpRequest = (config: ServerConfigShape, url: URL) =>
  Effect.gen(function* () {
    const remoteSessions = yield* RemoteSessionRegistryService;
    return yield* decideWithBillingPolicy(remoteSessions, (remoteBillingEnforced) =>
      isLegacyTokenAuthorized({ config, url, remoteBillingEnforced }),
    );
  });

function encodeCookie(input: {
  readonly name: string;
  readonly value: string;
  readonly expiresAt: DateTime.DateTime;
  readonly secure: boolean;
}) {
  return `${encodeURIComponent(input.name)}=${encodeURIComponent(input.value)}; Expires=${DateTime.toDate(input.expiresAt).toUTCString()}; HttpOnly; Path=/; SameSite=Lax${input.secure ? "; Secure" : ""}`;
}

function encodeExpiredCookie(input: { readonly name: string; readonly secure: boolean }) {
  return `${encodeURIComponent(input.name)}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; Path=/; SameSite=Lax${input.secure ? "; Secure" : ""}`;
}

function isBodyCapacityError(cause: unknown): boolean {
  if (Cause.isExceededCapacityError(cause)) return true;
  if (cause instanceof Error && cause.message === "maxBytes exceeded") return true;
  if (!cause || typeof cause !== "object") return false;
  const record = cause as { readonly reason?: unknown; readonly cause?: unknown };
  return (
    (record.cause !== undefined && record.cause !== cause && isBodyCapacityError(record.cause)) ||
    (record.reason !== undefined && isBodyCapacityError(record.reason))
  );
}

function mapPayloadError(message: string, cause: unknown) {
  if (
    cause &&
    typeof cause === "object" &&
    "status" in cause &&
    (cause as { readonly status?: unknown }).status === 413
  ) {
    return cause as { readonly message: string; readonly status: 413; readonly cause?: unknown };
  }
  return { message, status: 400 as const, cause };
}

const readEffectJson = (
  request: HttpServerRequest.HttpServerRequest,
  message: string,
): Effect.Effect<
  unknown,
  Error | { readonly message: string; readonly status: 413; readonly cause?: unknown }
> => {
  const declaredLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > AUTH_JSON_BODY_MAX_BYTES) {
    return Effect.fail({
      message: "Request body too large.",
      status: 413 as const,
    });
  }
  return request.json.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, FileSystem.Size(AUTH_JSON_BODY_MAX_BYTES)),
    Effect.mapError((cause) =>
      isBodyCapacityError(cause)
        ? { message: "Request body too large.", status: 413 as const, cause }
        : new (class extends Error {
            override readonly cause = cause;
          })(message),
    ),
  );
};

const readEffectBinary = (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number,
): Effect.Effect<
  Uint8Array,
  { readonly message: string; readonly status: number; readonly cause?: unknown }
> => {
  const declaredLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return Effect.fail({ message: "Request body too large.", status: 413 as const });
  }
  return request.arrayBuffer.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, FileSystem.Size(maxBytes)),
    Effect.map((buffer) => new Uint8Array(buffer)),
    Effect.mapError((cause) => ({
      message: isBodyCapacityError(cause)
        ? "Request body too large."
        : "Could not read request body.",
      status: isBodyCapacityError(cause) ? 413 : 400,
      cause,
    })),
  );
};

export const authEffectRouteLayer = HttpRouter.add(
  "*",
  "/api/auth/*",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const config = yield* ServerConfig;
    const serverAuth = yield* ServerAuth;
    const sessions = yield* SessionCredentialService;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });
    const authRequest = makeEffectAuthRequest(request);

    if (request.method === "GET" && url.pathname === "/api/auth/session") {
      return HttpServerResponse.jsonUnsafe(yield* serverAuth.getSessionState(authRequest));
    }

    if (request.method === "POST" && url.pathname === "/api/auth/bootstrap") {
      const payload = yield* readEffectJson(request, "Invalid bootstrap payload.").pipe(
        Effect.flatMap(decodeBootstrapInput),
        Effect.mapError((cause) => mapPayloadError("Invalid bootstrap payload.", cause)),
      );
      const result = yield* serverAuth.exchangeBootstrapCredential(payload.credential, {
        ...deriveAuthClientMetadata({
          headers: request.headers,
          remoteAddress: request.remoteAddress ?? null,
        }),
      });
      const secure = config.publicUrl !== undefined;
      let response = HttpServerResponse.jsonUnsafe(result.response, {
        headers: {
          "Set-Cookie": encodeCookie({
            name: sessions.cookieName,
            value: result.sessionToken,
            expiresAt: result.response.expiresAt,
            secure,
          }),
        },
      });
      if (config.mode === "desktop") {
        // A browser sends cookies from every app on this loopback host. A
        // port-scoped name identifies an older build, but only this install's
        // signing key and session store can prove the cookie belongs to it.
        for (const [name, token] of Object.entries(request.cookies)) {
          if (!token || name === sessions.cookieName || !isLegacyDesktopSessionCookieName(name))
            continue;
          const belongsToInstall = yield* sessions.verify(token).pipe(
            Effect.match({
              onSuccess: (session) => session.method === "browser-session-cookie",
              onFailure: () => false,
            }),
          );
          if (!belongsToInstall) continue;
          response = HttpServerResponse.setCookieUnsafe(response, name, "", {
            expires: new Date(0),
            maxAge: 0,
            httpOnly: true,
            path: "/",
            sameSite: "lax",
            ...(secure ? { secure: true } : {}),
          });
        }
      }
      return response;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/bootstrap/bearer") {
      const payload = yield* readEffectJson(request, "Invalid bootstrap payload.").pipe(
        Effect.flatMap(decodeBootstrapInput),
        Effect.mapError((cause) => mapPayloadError("Invalid bootstrap payload.", cause)),
      );
      return HttpServerResponse.jsonUnsafe(
        yield* serverAuth.exchangeBootstrapCredentialForBearerSession(payload.credential, {
          ...deriveAuthClientMetadata({
            headers: request.headers,
            remoteAddress: request.remoteAddress ?? null,
          }),
        }),
      );
    }

    const authenticatedMutationSession = requireAuthenticatedMutationRequest;

    if (request.method === "POST" && url.pathname === "/api/auth/ws-token") {
      const session = yield* authenticatedMutationSession;
      return HttpServerResponse.jsonUnsafe(yield* serverAuth.issueWebSocketToken(session));
    }

    if (request.method === "POST" && url.pathname === "/api/auth/pairing-token") {
      const session = yield* authenticatedMutationSession;
      if (session.role !== "owner")
        return HttpServerResponse.jsonUnsafe(
          { error: "Only owner sessions can create pairing credentials." },
          { status: 403 },
        );
      const payload =
        Number(request.headers["content-length"] ?? "0") > 0
          ? yield* readEffectJson(request, "Invalid pairing credential payload.").pipe(
              Effect.flatMap(decodeCreatePairingCredentialInput),
              Effect.mapError((cause) =>
                mapPayloadError("Invalid pairing credential payload.", cause),
              ),
            )
          : {};
      return HttpServerResponse.jsonUnsafe(yield* serverAuth.issuePairingCredential(payload));
    }

    if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      const session = yield* authenticatedMutationSession;
      return HttpServerResponse.jsonUnsafe(
        { revoked: yield* serverAuth.logoutSession(session.sessionId) },
        {
          headers: {
            "Set-Cookie": encodeExpiredCookie({
              name: sessions.cookieName,
              secure: config.publicUrl !== undefined,
            }),
          },
        },
      );
    }

    const ownerSession = Effect.gen(function* () {
      const session = yield* serverAuth.authenticateHttpRequest(authRequest);
      if (session.role !== "owner") {
        return yield* Effect.fail({
          message: "Only owner sessions can manage network access.",
          status: 403 as const,
        });
      }
      return session;
    });

    const ownerMutationSession = Effect.gen(function* () {
      const session = yield* authenticatedMutationSession;
      if (session.role !== "owner") {
        return yield* Effect.fail({
          message: "Only owner sessions can manage network access.",
          status: 403 as const,
        });
      }
      return session;
    });

    if (request.method === "GET" && url.pathname === "/api/auth/pairing-links") {
      yield* ownerSession;
      return HttpServerResponse.jsonUnsafe(yield* serverAuth.listPairingLinks());
    }

    if (request.method === "POST" && url.pathname === "/api/auth/pairing-links/revoke") {
      yield* ownerMutationSession;
      const payload = yield* readEffectJson(request, "Invalid revoke pairing link payload.").pipe(
        Effect.flatMap(decodeRevokePairingLinkInput),
        Effect.mapError((cause) => mapPayloadError("Invalid revoke pairing link payload.", cause)),
      );
      return HttpServerResponse.jsonUnsafe({
        revoked: yield* serverAuth.revokePairingLink(payload.id),
      });
    }

    if (request.method === "GET" && url.pathname === "/api/auth/clients") {
      const session = yield* ownerSession;
      return HttpServerResponse.jsonUnsafe(yield* serverAuth.listClientSessions(session.sessionId));
    }

    if (request.method === "POST" && url.pathname === "/api/auth/clients/revoke") {
      const session = yield* ownerMutationSession;
      const payload = yield* readEffectJson(request, "Invalid revoke client payload.").pipe(
        Effect.flatMap(decodeRevokeClientSessionInput),
        Effect.mapError((cause) => mapPayloadError("Invalid revoke client payload.", cause)),
      );
      return HttpServerResponse.jsonUnsafe({
        revoked: yield* serverAuth.revokeClientSession(session.sessionId, payload.sessionId),
      });
    }

    if (request.method === "POST" && url.pathname === "/api/auth/clients/revoke-others") {
      const session = yield* ownerMutationSession;
      return HttpServerResponse.jsonUnsafe({
        revokedCount: yield* serverAuth.revokeOtherClientSessions(session.sessionId),
      });
    }

    return HttpServerResponse.text("Not Found", { status: 404 });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            error:
              error instanceof Error
                ? error.message
                : String((error as { message?: unknown }).message ?? error),
          },
          {
            status:
              typeof (error as { status?: unknown }).status === "number"
                ? (error as { status: number }).status
                : 500,
          },
        ),
      ),
    ),
  ),
);

export const projectFaviconEffectRouteLayer = HttpRouter.add(
  "GET",
  "/api/project-favicon",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });
    // Desktop image requests carry the local startup token in the URL, just
    // like site favicons and attachment previews; remote servers require a session.
    const config = yield* ServerConfig;
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }
    const projectCwd = url.searchParams.get("cwd");
    if (!projectCwd) return HttpServerResponse.text("Missing cwd parameter", { status: 400 });
    const resolver = yield* ProjectFaviconResolver;
    const faviconPath = yield* resolver.resolvePath(projectCwd);
    if (!faviconPath) {
      // Cached like a found logo, so each new glyph does not rescan the folder.
      if (url.searchParams.get("fallback") === "none")
        return HttpServerResponse.empty({
          status: 204,
          headers: { "Cache-Control": PROJECT_FAVICON_CACHE_CONTROL },
        });
      return HttpServerResponse.text(FALLBACK_FAVICON_SVG, {
        status: 200,
        contentType: "image/svg+xml",
        headers: {
          "Cache-Control": PROJECT_FAVICON_CACHE_CONTROL,
          ...SVG_DOCUMENT_SECURITY_HEADERS,
        },
      });
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const fileInfo = yield* fileSystem
      .stat(faviconPath)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    if (!fileInfo || fileInfo.type !== "File") {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    // Reuse local-image/attachment streaming: the desktop route stack does not
    // supply the extra HttpPlatform service used by HttpServerResponse.file.
    return streamedFileResponse({
      stream: (offset, length) => fileSystem.stream(faviconPath, { offset, bytesToRead: length }),
      path: faviconPath,
      sizeBytes: Number(fileInfo.size),
      headers: {
        "Cache-Control": PROJECT_FAVICON_CACHE_CONTROL,
        // Repository-controlled bytes must stay inert even on direct navigation
        // or when the file contents do not match their image extension.
        ...SVG_DOCUMENT_SECURITY_HEADERS,
      },
    });
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

// Resolves a real website favicon by domain (cached server-side, deduped by host)
// so the UI can replace generic globe icons. Mirrors project-favicon's auth +
// SVG-fallback shape; the actual fetch/cache logic lives in siteFaviconCache.ts.
const siteFaviconEffectRouteLayer = HttpRouter.add(
  "GET",
  "/api/site-favicon",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    // Loaded via <img> tags, which cannot attach Authorization headers — accept the
    // same startup-token rule the local-image/attachments routes use so favicons
    // load in local dev without a session cookie.
    const config = yield* ServerConfig;
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }

    const domainParam = url.searchParams.get("domain") ?? url.searchParams.get("url");
    if (!domainParam) return HttpServerResponse.text("Missing domain parameter", { status: 400 });
    const host = tryParseHost(domainParam);
    if (!host) return HttpServerResponse.text("Invalid domain", { status: 400 });

    const favicon = yield* Effect.promise(() => resolveFavicon(host));
    if (!favicon.bytes) {
      return HttpServerResponse.text(FALLBACK_SITE_FAVICON_SVG, {
        status: 200,
        contentType: "image/svg+xml",
        headers: {
          "Cache-Control": SITE_FAVICON_CACHE_CONTROL_FALLBACK,
          ...SVG_DOCUMENT_SECURITY_HEADERS,
        },
      });
    }
    return HttpServerResponse.uint8Array(favicon.bytes, {
      status: 200,
      contentType: favicon.contentType ?? "image/x-icon",
      headers: {
        "Cache-Control": SITE_FAVICON_CACHE_CONTROL_SUCCESS,
        ...(favicon.contentType?.toLowerCase().startsWith("image/svg+xml")
          ? SVG_DOCUMENT_SECURITY_HEADERS
          : {}),
      },
    });
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

// Builds a ZIP export of a single thread (thread.json + transcript.md) and streams
// it back as a download. Loads only the requested thread detail so the export cost
// scales with that thread rather than the whole projection; mirrors the auth shape
// of the other binary GET routes (favicon/attachments).
const threadExportEffectRouteLayer = HttpRouter.add(
  "GET",
  "/api/thread-export",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    const config = yield* ServerConfig;
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }

    // Error responses need the trusted-origin CORS headers too: the desktop
    // app fetches cross-origin (synara://app), and without them the browser masks
    // a 400/404/409 body as an opaque network failure.
    const corsHeaders = localPreviewCorsHeaders({ config, request, url });

    const threadIdParam = url.searchParams.get("threadId")?.trim();
    if (!threadIdParam)
      return HttpServerResponse.text("Missing threadId parameter", {
        status: 400,
        headers: corsHeaders,
      });

    const snapshotQuery = yield* ProjectionSnapshotQuery;
    const threadOption = yield* snapshotQuery.getThreadDetailForExportById(
      ThreadId.makeUnsafe(threadIdParam),
    );
    if (Option.isNone(threadOption))
      return HttpServerResponse.text("Not Found", { status: 404, headers: corsHeaders });
    const thread = threadOption.value;

    const blockedReason = threadExportBlockedReason(thread);
    if (blockedReason !== null) {
      return HttpServerResponse.text(blockedReason, { status: 409, headers: corsHeaders });
    }

    const fileName = threadArchiveFileName({ title: thread.title, isoTimestamp: thread.updatedAt });
    return HttpServerResponse.stream(
      Stream.fromAsyncIterable(threadArchiveChunks(thread), (cause) => cause),
      {
        status: 200,
        contentType: "application/zip",
        headers: {
          "Content-Disposition": attachmentContentDisposition(fileName),
          "Cache-Control": "no-store",
          ...corsHeaders,
          "Access-Control-Expose-Headers": "Content-Disposition",
        },
      },
    );
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

export const editorIconEffectRouteLayer = HttpRouter.add(
  "GET",
  EDITOR_ICON_ROUTE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    const config = yield* ServerConfig;
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const payload = yield* resolveEditorIconHttpPayload({
      url,
      serverConfig: config,
      fileSystem,
    });
    return toEffectHttpResponse(payload);
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

// Node rejects header values outside Latin-1 (ERR_INVALID_CHAR) inside the
// platform's writeHead, which leaves the response hanging. Printable ASCII names
// keep the quoted form. Anything else goes only in the RFC 5987 `filename*` form,
// because browserDownload.ts reads only `filename=` and would prefer a lossy
// ASCII fallback over the full name the web client already has.
function attachmentContentDisposition(fileName: string): string {
  const safeFileName = fileName.replaceAll('"', "");
  if (/^[\x20-\x7e]*$/.test(safeFileName)) {
    return `attachment; filename="${safeFileName}"`;
  }
  // encodeURIComponent throws on lone surrogates and leaves `'()*` bare, which
  // RFC 5987 does not allow unencoded.
  const encoded = encodeURIComponent(safeFileName.replace(/\p{Cs}/gu, "\uFFFD")).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename*=UTF-8''${encoded}`;
}

// Streams a disk file as the response body instead of buffering it in memory:
// preview files can be large (PDFs especially), and a full-file buffer per
// request is an easy way to balloon server memory under concurrent loads.
// Callers must have stat'ed the file already — an unreadable file after that
// point aborts the connection mid-stream, which clients surface as a failed
// load (the same outcome the buffered 404 produced, minus the status code).
function streamedFileResponse(input: {
  readonly path: string;
  readonly sizeBytes: number;
  readonly headers: Record<string, string>;
  readonly range?: string | undefined;
  readonly stream: (offset: number, length: number) => Stream.Stream<Uint8Array, unknown>;
}): HttpServerResponse.HttpServerResponse {
  const headers = { ...input.headers, "Accept-Ranges": "bytes" };
  let start = 0;
  let end = input.sizeBytes - 1;
  if (input.range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(input.range);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, input.sizeBytes - Number(match[2]));
      end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
    } else start = Number.NaN;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start >= input.sizeBytes
    ) {
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...headers, "Content-Range": `bytes */${input.sizeBytes}` },
      });
    }
  }
  const length = Math.max(0, end - start + 1);
  return HttpServerResponse.stream(input.stream(start, length), {
    status: input.range === undefined ? 200 : 206,
    contentType: Mime.getType(input.path) ?? "application/octet-stream",
    contentLength: length,
    headers: {
      ...headers,
      ...(input.range === undefined
        ? {}
        : { "Content-Range": `bytes ${start}-${end}/${input.sizeBytes}` }),
    },
  });
}

export const localImageEffectRouteLayer = HttpRouter.add(
  "GET",
  LOCAL_IMAGE_ROUTE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    const config = yield* ServerConfig;
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }

    // Dedicated per-account Codex homes anchor their own generated-image roots;
    // resolve them from settings when the service can be read so those images
    // stay servable. When settings are unavailable, configured roots cannot be
    // trusted, but auth-fresh live session homes remain eligible.
    const settingsService = yield* Effect.serviceOption(ServerSettingsService);
    const codexSettingsScope = Option.isSome(settingsService)
      ? yield* settingsService.value.getSettings.pipe(
          Effect.map((settings) => ({
            configuredHomePaths: codexConfiguredHomePathsFromSettings(
              settings,
              resolveCodexImportHome(config.stateDir),
            ),
            enabledProviderInstanceIds: enabledCodexProviderInstanceIdsFromSettings(settings),
          })),
          Effect.catch(() => Effect.succeed(null)),
        )
      : null;
    const adapterRegistry = yield* Effect.serviceOption(ProviderAdapterRegistry);
    const liveCodexHomePaths = Option.isSome(adapterRegistry)
      ? yield* adapterRegistry.value.getByProvider("codex").pipe(
          Effect.flatMap((adapter) =>
            adapter.listGeneratedImageHomePaths
              ? adapter.listGeneratedImageHomePaths(
                  codexSettingsScope
                    ? {
                        enabledProviderInstanceIds: codexSettingsScope.enabledProviderInstanceIds,
                      }
                    : undefined,
                )
              : Effect.succeed<readonly CodexGeneratedImageHomeCandidate[]>([]),
          ),
          Effect.catch(() => Effect.succeed<readonly CodexGeneratedImageHomeCandidate[]>([])),
        )
      : [];
    const codexHomePaths: readonly CodexGeneratedImageHomeCandidate[] = [
      ...(codexSettingsScope?.configuredHomePaths ?? []),
      ...liveCodexHomePaths,
    ];

    const previewFile = yield* Effect.promise(() =>
      resolveAllowedLocalPreviewFile({
        requestedPath: url.searchParams.get("path"),
        cwd: url.searchParams.get("cwd"),
        codexHomePaths,
        scratchWorkspacesRoot: resolveScratchWorkspacesRoot(),
        allowAbsoluteLocalPreviewFile: true,
        previewGrant: url.searchParams.get("grant"),
      }).catch(() => null),
    );
    if (!previewFile) {
      return HttpServerResponse.text("Not Found", {
        status: 404,
        headers: localPreviewCorsHeaders({ config, request, url }),
      });
    }

    // Stream (don't use HttpServerResponse.file, which depends on
    // Etag.Generator/Path services and was failing with a 500 here).
    const fileSystem = yield* FileSystem.FileSystem;
    const isDownload = url.searchParams.get("download") === "1";
    const isSvg = nodePath.extname(previewFile.path).toLowerCase() === ".svg";
    const { videoEtag } = previewFile;
    // If-Range requires a strong match. A stale validator gets the complete
    // current representation and no Content-Range, so it cannot be spliced in.
    const ifRange = request.headers["if-range"];
    const range =
      videoEtag === undefined || ifRange === undefined || ifRange === videoEtag
        ? request.headers.range
        : undefined;
    return streamedFileResponse({
      path: previewFile.path,
      sizeBytes: previewFile.sizeBytes,
      range,
      stream: (offset, length) =>
        videoEtag === undefined
          ? fileSystem.stream(previewFile.path, { offset, bytesToRead: length })
          : Stream.fromAsyncIterable(
              readVersionedLocalVideo(previewFile.path, videoEtag, offset, length),
              (cause) => cause,
            ),
      headers: {
        "Cache-Control": videoEtag === undefined ? "private, max-age=60" : "private, no-store",
        ...(videoEtag === undefined
          ? {}
          : {
              ETag: videoEtag,
              "Access-Control-Expose-Headers": "ETag, Accept-Ranges, Content-Range",
            }),
        // The PDF viewer fetches bytes from either the desktop app origin or
        // the configured Vite dev origin. Reflect only those trusted origins:
        // auth-token-less local servers must not expose workspace files to any
        // random web page that can guess path/cwd query params.
        ...localPreviewCorsHeaders({ config, request, url }),
        // PDFs render in an unsandboxed same-origin iframe; never let the
        // browser second-guess the declared content type.
        "X-Content-Type-Options": "nosniff",
        ...(isSvg ? SVG_DOCUMENT_SECURITY_HEADERS : {}),
        ...(isDownload
          ? { "Content-Disposition": attachmentContentDisposition(previewFile.fileName) }
          : {}),
      },
    });
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

const binaryUploadEffectHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = HttpServerRequest.toURL(request);
  if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });
  const config = yield* ServerConfig;
  const corsHeaders = trustedMutationCorsHeaders({ request, url, config });
  if (corsHeaders === null) {
    return HttpServerResponse.jsonUnsafe(
      { error: "Trusted request origin required." },
      { status: 403 },
    );
  }
  if (request.method === "OPTIONS") {
    return HttpServerResponse.empty({ status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return HttpServerResponse.text("Method Not Allowed", { status: 405, headers: corsHeaders });
  }
  const localMutation = yield* decideWithBillingPolicy(
    yield* RemoteSessionRegistryService,
    (remoteBillingEnforced) =>
      (remoteBillingEnforced && isTrustedLocalServerToken(config, url.searchParams.get("token"))) ||
      (!request.headers.authorization &&
        isLegacyTokenAuthorized({ config, url, remoteBillingEnforced })),
  );
  const mutationSession = localMutation ? null : yield* requireAuthenticatedMutationRequest;
  const attachmentPrincipal =
    mutationSession === null
      ? LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL
      : attachmentPrincipalForSession(mutationSession.sessionId);

  if (url.pathname === ATTACHMENT_UPLOAD_ROUTE_PATH) {
    const type = url.searchParams.get("type");
    const threadId = url.searchParams.get("threadId")?.trim() ?? "";
    const name = url.searchParams.get("name") ?? "";
    const mimeType = url.searchParams.get("mimeType") ?? "";
    if ((type !== "image" && type !== "file") || !threadId || !name || !mimeType) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Attachment upload metadata is invalid." },
        { status: 400, headers: corsHeaders },
      );
    }
    const maxBytes =
      type === "image" ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
    const declaredLength = Number(request.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Request body too large." },
        { status: 413, headers: corsHeaders },
      );
    }
    const reservedBytes =
      Number.isSafeInteger(declaredLength) && declaredLength > 0 && declaredLength <= maxBytes
        ? declaredLength
        : maxBytes;
    const repository = yield* ManagedAttachmentRepository;
    const now = new Date().toISOString();
    const reservation = yield* reserveManagedAttachmentUpload({
      type,
      threadId,
      name,
      mimeType,
      reservedBytes,
      now,
      principal: attachmentPrincipal,
      repository,
    });
    const bytes = yield* readEffectBinary(request, maxBytes).pipe(
      Effect.tapError(() =>
        repository
          .cancelStaged({
            attachmentId: reservation.attachmentId,
            ownerKind: attachmentPrincipal.ownerKind,
            ownerId: attachmentPrincipal.ownerId,
            reason: "upload-body-failed",
            requestedAt: new Date().toISOString(),
          })
          .pipe(Effect.ignore),
      ),
    );
    const attachment = yield* persistReservedManagedAttachment({
      reservation,
      bytes,
      attachmentsDir: config.attachmentsDir,
      now: new Date().toISOString(),
      principal: attachmentPrincipal,
      repository,
    });
    return HttpServerResponse.jsonUnsafe(attachment, { status: 201, headers: corsHeaders });
  }

  if (url.pathname === ATTACHMENT_THUMBNAIL_ROUTE_PATH) {
    const threadId = url.searchParams.get("threadId")?.trim() ?? "";
    const attachmentId = url.searchParams.get("attachmentId")?.trim() ?? "";
    if (!threadId || !/^att_v2_[0-9a-f]{32}$/u.test(attachmentId)) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Attachment thumbnail metadata is invalid." },
        { status: 400, headers: corsHeaders },
      );
    }
    const declaredLength = Number(request.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > ATTACHMENT_THUMBNAIL_MAX_BYTES) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Request body too large." },
        { status: 413, headers: corsHeaders },
      );
    }
    const bytes = yield* readEffectBinary(request, ATTACHMENT_THUMBNAIL_MAX_BYTES);
    yield* persistManagedAttachmentThumbnail({
      attachmentId,
      threadId,
      bytes,
      attachmentsDir: config.attachmentsDir,
      principal: attachmentPrincipal,
      repository: yield* ManagedAttachmentRepository,
    });
    return HttpServerResponse.empty({ status: 204, headers: corsHeaders });
  }

  if (url.pathname === ATTACHMENT_CANCEL_ROUTE_PATH) {
    const payload = yield* readEffectJson(request, "Invalid attachment cancellation payload.");
    const attachmentId =
      payload && typeof payload === "object" && "attachmentId" in payload
        ? String((payload as { readonly attachmentId?: unknown }).attachmentId ?? "").trim()
        : "";
    if (!attachmentId || attachmentId.length > 128 || !/^[a-z0-9_-]+$/iu.test(attachmentId)) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Attachment cancellation payload is invalid." },
        { status: 400, headers: corsHeaders },
      );
    }
    const repository = yield* ManagedAttachmentRepository;
    const result = yield* repository.cancelStaged({
      attachmentId,
      ownerKind: attachmentPrincipal.ownerKind,
      ownerId: attachmentPrincipal.ownerId,
      reason: "client-cancelled",
      requestedAt: new Date().toISOString(),
    });
    if (result.status === "not-found") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Attachment not found." },
        { status: 404, headers: corsHeaders },
      );
    }
    if (result.status === "already-claimed") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Attachment is already committed." },
        { status: 409, headers: corsHeaders },
      );
    }
    return HttpServerResponse.jsonUnsafe(
      { cancelled: true },
      { status: 200, headers: corsHeaders },
    );
  }

  if (url.pathname === LIBRARY_UPLOAD_ROUTE_PATH) {
    const projectIdParam = url.searchParams.get("projectId")?.trim() ?? "";
    const relativeDirectory = url.searchParams.get("relativePath")?.trim() ?? "";
    const name = url.searchParams.get("name") ?? "";
    if (!projectIdParam || !name) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Library upload metadata is invalid." },
        { status: 400, headers: corsHeaders },
      );
    }
    const declaredLength = Number(request.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Request body too large." },
        { status: 413, headers: corsHeaders },
      );
    }
    return yield* Effect.gen(function* () {
      // Library writes are owner-only: a non-owner session gets read access
      // through the RPC surface but cannot mutate the library over HTTP.
      if (mutationSession !== null && mutationSession.role !== "owner") {
        return yield* new LibraryError({
          message: "Owner authorization is required for this operation.",
          code: "forbidden",
        });
      }
      if (!isServerGroupsEnabled()) {
        return yield* new LibraryError({ message: GROUPS_BETA_ONLY_MESSAGE, code: "forbidden" });
      }
      const projectId = ProjectId.makeUnsafe(projectIdParam);
      const projectionReadModelQuery = yield* ProjectionSnapshotQuery;
      const shell = yield* projectionReadModelQuery.getProjectShellById(projectId);
      const isGroupContainer =
        Option.isSome(shell) &&
        isGroupCoordinatorHostProject({
          kind: shell.value.kind,
          workspaceRoot: shell.value.workspaceRoot,
          groupsWorkspaceRoot: config.groupsWorkspaceRoot,
          studioWorkspaceRoot: config.studioWorkspaceRoot,
        });
      if (!isGroupContainer) {
        return yield* new LibraryError({
          message: "The hub library is only available on hub containers.",
          code: "forbidden",
        });
      }
      const normalizedName = yield* normalizeLibraryRelativePath(name);
      if (normalizedName !== name || normalizedName.includes("/")) {
        return yield* new LibraryError({
          message: "Library upload name must be a file name, not a path.",
          code: "invalid",
        });
      }
      const bytes = yield* readEffectBinary(request, PROVIDER_SEND_TURN_MAX_FILE_BYTES);
      const git = yield* GitCore;
      // The root resolves inside the project lock so a configure-time move
      // cannot have an upload land in the pre-move directory.
      return yield* withLibraryRootLock(
        projectId,
        Effect.gen(function* () {
          const agentConfig = Option.getOrNull(
            yield* (yield* ProjectAgentRepository).getConfig(projectId),
          );
          const root = yield* resolveLibraryRoot({
            stateDir: config.stateDir,
            projectId,
            libraryPath: agentConfig?.libraryPath,
          });
          yield* assertLibraryRootLocation({
            root,
            stateDir: config.stateDir,
            groupsWorkspaceRoot: config.groupsWorkspaceRoot,
            studioWorkspaceRoot: config.studioWorkspaceRoot,
            isCustomPath: agentConfig?.libraryPath !== undefined,
            projectId,
          });
          return yield* withLibraryQueue(
            root,
            Effect.gen(function* () {
              yield* ensureLibraryRepo(git, root, projectId, {
                isManaged: agentConfig?.libraryPath === undefined,
              });
              const relativePath = relativeDirectory
                ? `${yield* normalizeLibraryRelativePath(relativeDirectory)}/${normalizedName}`
                : normalizedName;
              const target = yield* resolveLibraryWriteTarget(root, relativePath);
              yield* writeFileStringAtomically({ filePath: target, contents: bytes });
              yield* commitLibraryChange(git, root, `Add ${relativePath}`);
              const stat = yield* Effect.tryPromise({
                try: () => fs.stat(target),
                catch: () => new LibraryError({ message: "Library upload did not persist." }),
              });
              yield* Effect.forkDetach(
                withLibraryQueue(
                  root,
                  pushLibraryIfConfigured({
                    git,
                    root,
                    libraryRemoteUrl: agentConfig?.libraryRemoteUrl,
                    libraryPushOnChange: agentConfig?.libraryPushOnChange,
                  }),
                ),
              );
              return {
                name: normalizedName,
                relativePath,
                kind: "file" as const,
                sizeBytes: bytes.length,
                modifiedAt: stat.mtime.toISOString(),
              };
            }),
          );
        }),
      );
    }).pipe(
      Effect.map((entry) =>
        HttpServerResponse.jsonUnsafe(entry, { status: 201, headers: corsHeaders }),
      ),
      // Errors become responses here (not in the outer catch) so they keep
      // the CORS headers every other branch of this handler returns.
      Effect.catch((cause) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: cause instanceof Error ? cause.message : "Library upload failed." },
            {
              status:
                cause instanceof LibraryError
                  ? cause.code === "forbidden"
                    ? 403
                    : cause.code === "not-found"
                      ? 404
                      : cause.code === "conflict"
                        ? 409
                        : 400
                  : cause &&
                      typeof cause === "object" &&
                      typeof (cause as { status?: unknown }).status === "number"
                    ? (cause as { status: number }).status
                    : 500,
              headers: corsHeaders,
            },
          ),
        ),
      ),
    );
  }

  const onDeviceOnly = url.pathname === ON_DEVICE_VOICE_UPLOAD_ROUTE_PATH;
  if (onDeviceOnly || url.pathname === VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH) {
    const provider = url.searchParams.get("provider")?.trim() ?? "";
    const providerInstanceId = url.searchParams.get("providerInstanceId")?.trim() || undefined;
    const cwd = url.searchParams.get("cwd")?.trim() ?? "";
    const threadId = url.searchParams.get("threadId")?.trim() || undefined;
    const mimeType = url.searchParams.get("mimeType")?.trim() ?? "";
    const sampleRateHz = Number(url.searchParams.get("sampleRateHz"));
    const durationMs = Number(url.searchParams.get("durationMs"));
    if (
      !Schema.is(ProviderKind)(provider) ||
      (providerInstanceId !== undefined && !Schema.is(ProviderInstanceId)(providerInstanceId)) ||
      !cwd ||
      !mimeType ||
      !Number.isSafeInteger(sampleRateHz) ||
      !Number.isSafeInteger(durationMs)
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Voice transcription metadata is invalid." },
        { status: 400, headers: corsHeaders },
      );
    }
    const releaseUpload = voiceUploadAdmissionGate.tryAcquire();
    if (!releaseUpload) {
      return HttpServerResponse.jsonUnsafe(
        { error: VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE },
        { status: 429, headers: corsHeaders },
      );
    }
    return yield* Effect.gen(function* () {
      const bytes = yield* readEffectBinary(request, SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES);
      yield* Effect.try({
        try: () => validateBinaryVoiceAudio(bytes, { mimeType, sampleRateHz, durationMs }),
        catch: (cause) =>
          Object.assign(cause instanceof Error ? cause : new Error("Invalid voice recording."), {
            status: 400,
          }),
      });
      const registry = yield* ProviderAdapterRegistry;
      const serverSettings = yield* ServerSettingsService;
      const settings = yield* serverSettings.getSettings;
      const config = yield* ServerConfig;
      // On-device dictation first: the clip never leaves this host. The attempt
      // reports whether cloud may run; only a refusal throws, and that throw is
      // the on-device privacy promise, not a hint to try the network.
      const localAttempt = yield* Effect.tryPromise({
        try: (signal) =>
          transcribeVoiceLocally({
            wav: bytes,
            onDeviceOnly,
            stateDirectory: config.stateDir,
            settings,
            signal,
          }),
        catch: (error) => error,
      });
      const routing = routeVoiceTranscription(localAttempt);
      if (routing.kind === "local") {
        return HttpServerResponse.jsonUnsafe(routing.result, { status: 200, headers: corsHeaders });
      }
      const instance = resolveProviderInstance(settings, {
        provider,
        ...(providerInstanceId ? { instanceId: providerInstanceId } : {}),
      });
      if (!instance || instance.driver !== provider || !instance.enabled) {
        return HttpServerResponse.jsonUnsafe(
          {
            error: `Voice transcription provider instance '${providerInstanceId ?? provider}' is unavailable.`,
          },
          { status: 409, headers: corsHeaders },
        );
      }
      const adapter = yield* getEnabledProviderAdapter(instance.driver, serverSettings, registry);
      if (!adapter.transcribeVoice) {
        return HttpServerResponse.jsonUnsafe(
          { error: `Voice transcription is unavailable for provider '${provider}'.` },
          { status: 400, headers: corsHeaders },
        );
      }
      const providerOptions = providerStartOptionsFromInstance(instance);
      const result = yield* adapter.transcribeVoice({
        provider: instance.driver,
        providerInstanceId: instance.instanceId,
        ...(providerOptions ? { providerOptions } : {}),
        cwd,
        ...(threadId ? { threadId: ThreadId.makeUnsafe(threadId) } : {}),
        mimeType,
        sampleRateHz,
        durationMs,
        audioBase64: Buffer.from(bytes).toString("base64"),
      });
      return HttpServerResponse.jsonUnsafe(
        routing.fallbackReason === null
          ? result
          : withFallbackReason(result, routing.fallbackReason),
        { status: 200, headers: corsHeaders },
      );
    }).pipe(Effect.ensuring(Effect.sync(releaseUpload)));
  }

  return HttpServerResponse.text("Not Found", { status: 404, headers: corsHeaders });
}).pipe(
  Effect.catch((error) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig;
      const url = HttpServerRequest.toURL(request);
      const headers = url ? trustedMutationCorsHeaders({ request, url, config }) : null;
      const response =
        error instanceof AuthError
          ? authErrorResponse(error)
          : HttpServerResponse.jsonUnsafe(
              {
                error:
                  error instanceof Error
                    ? error.message
                    : String((error as { readonly message?: unknown }).message ?? error),
              },
              {
                status:
                  typeof (error as { readonly status?: unknown }).status === "number"
                    ? (error as { readonly status: number }).status
                    : 500,
              },
            );
      // Browser clients need the original error body, including authentication
      // and provider failures. Never reflect an untrusted origin here.
      return HttpServerResponse.setHeaders(response, headers ?? {});
    }),
  ),
);

export const binaryUploadEffectRouteLayer = Layer.mergeAll(
  HttpRouter.add("*", ATTACHMENT_UPLOAD_ROUTE_PATH, binaryUploadEffectHandler),
  HttpRouter.add("*", ATTACHMENT_CANCEL_ROUTE_PATH, binaryUploadEffectHandler),
  HttpRouter.add("*", ATTACHMENT_THUMBNAIL_ROUTE_PATH, binaryUploadEffectHandler),
  HttpRouter.add("*", VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH, binaryUploadEffectHandler),
  HttpRouter.add("*", ON_DEVICE_VOICE_UPLOAD_ROUTE_PATH, binaryUploadEffectHandler),
  HttpRouter.add("*", LIBRARY_UPLOAD_ROUTE_PATH, binaryUploadEffectHandler),
);

export const attachmentsEffectRouteLayer = HttpRouter.add(
  "GET",
  `${ATTACHMENTS_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    const config = yield* ServerConfig;
    // Desktop image tags cannot attach Authorization headers; preserve the same
    // startup token rule that the WebSocket route already accepts.
    if (!(yield* isLocalHttpRequest(config, url))) {
      yield* requireAuthenticatedRequest;
    }

    const rawRelativePath = url.pathname.slice(ATTACHMENTS_ROUTE_PREFIX.length);
    const normalizedRelativePath = normalizeAttachmentRelativePath(rawRelativePath);
    if (!normalizedRelativePath) {
      return HttpServerResponse.text("Invalid attachment path", { status: 400 });
    }
    if (
      normalizedRelativePath.startsWith("objects/") ||
      normalizedRelativePath.startsWith(".staging/") ||
      // Agent-authored visual HTML must never load from the app origin; clients
      // fetch it over the authenticated socket and run it in a sandboxed frame.
      // Case-insensitive: the attachments root may sit on a case-insensitive volume.
      normalizedRelativePath.toLowerCase().startsWith(`${INLINE_VISUALS_DIRECTORY}/`)
    ) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }

    const isIdLookup =
      !normalizedRelativePath.includes("/") && !normalizedRelativePath.includes(".");
    const managedBlob =
      isIdLookup && normalizedRelativePath.startsWith("att_v2_")
        ? yield* (yield* ManagedAttachmentRepository).findClaimedById({
            attachmentId: normalizedRelativePath,
          })
        : Option.none();
    const filePath = Option.isSome(managedBlob)
      ? resolveAttachmentRelativePath({
          attachmentsDir: config.attachmentsDir,
          relativePath: managedBlob.value.relativePath,
        })
      : isIdLookup && !normalizedRelativePath.startsWith("att_v2_")
        ? resolveAttachmentPathById({
            attachmentsDir: config.attachmentsDir,
            attachmentId: normalizedRelativePath,
          })
        : !isIdLookup
          ? resolveAttachmentRelativePath({
              attachmentsDir: config.attachmentsDir,
              relativePath: normalizedRelativePath,
            })
          : null;
    if (!filePath) {
      return HttpServerResponse.text(isIdLookup ? "Not Found" : "Invalid attachment path", {
        status: isIdLookup ? 404 : 400,
      });
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const fileInfo = yield* fileSystem
      .stat(filePath)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    if (!fileInfo || fileInfo.type !== "File") {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    if (
      Option.isSome(managedBlob) &&
      managedBlob.value.sizeBytes !== null &&
      Number(fileInfo.size) !== managedBlob.value.sizeBytes
    ) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }

    // Attachment access is session/token gated and attachments are mutable
    // lifecycle resources: deletion or session revocation must take effect on
    // the next request, including when a shared proxy is present.
    const lifecycleHeaders = { "Cache-Control": "private, no-store", Pragma: "no-cache" };

    // Transcript thumbnails ask for the small sidecar; an image without one
    // (older messages, clients that never upload one) falls back to the original.
    if (
      Option.isSome(managedBlob) &&
      managedBlob.value.kind === "image" &&
      url.searchParams.get("variant") === "thumbnail"
    ) {
      const thumbnail = yield* Effect.promise(() => readManagedAttachmentThumbnail(filePath));
      if (thumbnail) {
        return HttpServerResponse.uint8Array(thumbnail.bytes, {
          status: 200,
          contentType: thumbnail.mimeType,
          headers: { ...lifecycleHeaders, "X-Content-Type-Options": "nosniff" },
        });
      }
    }

    // Mirror local-image serving instead of using HttpServerResponse.file; the Effect
    // route stack used by the desktop server can miss that helper's file services.
    return streamedFileResponse({
      path: filePath,
      sizeBytes: Number(fileInfo.size),
      range: request.headers.range,
      stream: (offset, length) => fileSystem.stream(filePath, { offset, bytesToRead: length }),
      headers: {
        ...lifecycleHeaders,
        ...(nodePath.extname(filePath).toLowerCase() === ".svg"
          ? SVG_DOCUMENT_SECURITY_HEADERS
          : {}),
      },
    });
  }).pipe(Effect.catchTag("AuthError", (error) => Effect.succeed(authErrorResponse(error)))),
);

interface CachedImmutableStaticAsset {
  readonly data: Uint8Array;
  readonly etag: string;
  readonly contentType: string;
  readonly encoding: string | undefined;
  readonly byteLength: number;
}

const IMMUTABLE_STATIC_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const immutableStaticAssetCache = new Map<string, CachedImmutableStaticAsset>();
let immutableStaticAssetCacheBytes = 0;

function getCachedImmutableStaticAsset(key: string): CachedImmutableStaticAsset | undefined {
  const hit = immutableStaticAssetCache.get(key);
  if (!hit) return undefined;
  immutableStaticAssetCache.delete(key);
  immutableStaticAssetCache.set(key, hit);
  return hit;
}

function setCachedImmutableStaticAsset(key: string, entry: CachedImmutableStaticAsset): void {
  if (entry.byteLength > IMMUTABLE_STATIC_CACHE_MAX_BYTES / 4) return;
  const previous = immutableStaticAssetCache.get(key);
  if (previous) {
    immutableStaticAssetCacheBytes -= previous.byteLength;
    immutableStaticAssetCache.delete(key);
  }
  while (
    immutableStaticAssetCacheBytes + entry.byteLength > IMMUTABLE_STATIC_CACHE_MAX_BYTES &&
    immutableStaticAssetCache.size > 0
  ) {
    const oldestKey = immutableStaticAssetCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = immutableStaticAssetCache.get(oldestKey);
    immutableStaticAssetCache.delete(oldestKey);
    if (oldest) immutableStaticAssetCacheBytes -= oldest.byteLength;
  }
  immutableStaticAssetCache.set(key, entry);
  immutableStaticAssetCacheBytes += entry.byteLength;
}

function cachedImmutableStaticResponse(
  cached: CachedImmutableStaticAsset,
  cacheHeaders: { readonly "Cache-Control": string; readonly Vary: string },
  ifNoneMatch: string | undefined,
) {
  const encodingHeaders = cached.encoding ? { "Content-Encoding": cached.encoding } : {};
  const headers = { ...cacheHeaders, ...encodingHeaders, ETag: cached.etag };
  if (ifNoneMatchSatisfies(ifNoneMatch, cached.etag)) {
    return HttpServerResponse.empty({ status: 304, headers });
  }
  return HttpServerResponse.uint8Array(cached.data, {
    status: 200,
    contentType: cached.contentType,
    headers,
  });
}

export const staticAndDevEffectRouteLayer = HttpRouter.add(
  "GET",
  "*",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (!url) return HttpServerResponse.text("Bad Request", { status: 400 });

    const config = yield* ServerConfig;
    if (config.devUrl) {
      return HttpServerResponse.redirect(config.devUrl.toString(), { status: 302 });
    }

    if (!config.staticDir) {
      return HttpServerResponse.text("No static directory configured and no dev URL set.", {
        status: 503,
      });
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staticRoot = path.resolve(config.staticDir);
    const requestPath = url.pathname === "/" ? "/index.html" : url.pathname;
    const rawRelativePath = requestPath.replace(/^[/\\]+/, "");
    const relativePath = path.normalize(rawRelativePath).replace(/^[/\\]+/, "");
    if (
      relativePath.length === 0 ||
      rawRelativePath.startsWith("..") ||
      relativePath.startsWith("..") ||
      relativePath.includes("\0")
    ) {
      return HttpServerResponse.text("Invalid static file path", { status: 400 });
    }
    if (isSidecarRequestPath(relativePath)) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }

    const isWithinStaticRoot = (candidate: string) =>
      candidate === staticRoot ||
      candidate.startsWith(staticRoot.endsWith(path.sep) ? staticRoot : `${staticRoot}${path.sep}`);

    // Resolve the root and the file for each request. A symlinked build can be
    // replaced while the server is still running, including when assets are cached.
    const canonicalStaticRoot = yield* fileSystem
      .realPath(staticRoot)
      .pipe(Effect.orElseSucceed(() => staticRoot));
    const canonicalPrefix = canonicalStaticRoot.endsWith(path.sep)
      ? canonicalStaticRoot
      : `${canonicalStaticRoot}${path.sep}`;
    const resolveStaticFile = Effect.fn(function* (candidate: string) {
      const real = yield* fileSystem.realPath(candidate).pipe(Effect.orElseSucceed(() => null));
      return real !== null && real.startsWith(canonicalPrefix) ? real : null;
    });

    let filePath = path.resolve(staticRoot, relativePath);
    if (!isWithinStaticRoot(filePath)) {
      return HttpServerResponse.text("Invalid static file path", { status: 400 });
    }
    if (!path.extname(filePath)) {
      filePath = path.resolve(filePath, "index.html");
      if (!isWithinStaticRoot(filePath)) {
        return HttpServerResponse.text("Invalid static file path", { status: 400 });
      }
    }

    // Serves a resolved static file, preferring build-time .br/.gz sidecars
    // when the client accepts them. Content-Type always reflects the
    // underlying file; Vary is set even on identity responses so shared
    // caches never hand a compressed body to a client that cannot decode it.
    // Every response carries an ETag derived from the served file (sidecar's
    // when a sidecar is served, so validators differ per encoding), making
    // no-cache revalidation a 304 instead of a full re-transfer.
    const serveStaticFile = Effect.fn(function* (resolvedPath: string) {
      const relativeResolved = path.relative(staticRoot, resolvedPath).replaceAll("\\", "/");
      const cacheControl = staticCacheControl(relativeResolved);
      const isImmutableAsset = relativeResolved.startsWith("assets/");
      const cacheHeaders = {
        "Cache-Control": cacheControl,
        Vary: "Accept-Encoding",
      };
      const ifNoneMatch = request.headers["if-none-match"];
      const baseContentType = Mime.getType(resolvedPath) ?? "application/octet-stream";
      const contentType =
        baseContentType === "text/html" ? "text/html; charset=utf-8" : baseContentType;
      const respond = Effect.fn(function* (servedPath: string, encoding?: string) {
        const real = yield* resolveStaticFile(servedPath);
        if (real === null) return null;
        // Include the representation URL so aliases with different MIME types
        // never share cached headers even when they resolve to the same file.
        const cacheKey = isImmutableAsset ? `${canonicalStaticRoot}\0${servedPath}\0${real}` : null;
        if (cacheKey !== null) {
          const cached = getCachedImmutableStaticAsset(cacheKey);
          if (cached) return cachedImmutableStaticResponse(cached, cacheHeaders, ifNoneMatch);
        }
        const info = yield* fileSystem.stat(real).pipe(Effect.orElseSucceed(() => null));
        if (!info || info.type !== "File") return null;
        const etag = staticEtag(Number(info.size), info.mtime?.getTime() ?? 0, encoding);
        const encodingHeaders = encoding ? { "Content-Encoding": encoding } : {};
        const headers = { ...cacheHeaders, ...encodingHeaders, ETag: etag };
        if (ifNoneMatchSatisfies(ifNoneMatch, etag)) {
          return HttpServerResponse.empty({ status: 304, headers });
        }
        const data = yield* fileSystem
          .readFile(real)
          .pipe(Effect.catch(() => Effect.succeed(null)));
        if (!data) return null;
        if (cacheKey !== null) {
          setCachedImmutableStaticAsset(cacheKey, {
            data,
            etag,
            contentType,
            encoding,
            byteLength: data.byteLength,
          });
        }
        return HttpServerResponse.uint8Array(data, { status: 200, contentType, headers });
      });
      const preference = negotiateStaticEncodingPreference(request.headers["accept-encoding"]);
      // Candidates are ranked by client weight with identity (null) in its own
      // ranked position, so a client preferring identity over a coding is not
      // handed a sidecar it ranked lower.
      for (const candidate of preference.candidates) {
        if (candidate === null) {
          const identityResponse = yield* respond(resolvedPath);
          if (identityResponse) return identityResponse;
          continue;
        }
        const sidecarPath = `${resolvedPath}${candidate.sidecarExtension}`;
        // Sidecars share the traversal guard with their source file: appending
        // an extension cannot escape the root, but keep the invariant explicit.
        if (!isWithinStaticRoot(sidecarPath)) continue;
        const sidecarResponse = yield* respond(sidecarPath, candidate.encoding);
        if (sidecarResponse) return sidecarResponse;
      }
      // Nothing acceptable was servable. With identity excluded that is a 406
      // per RFC 9110 §12.5.3; otherwise the file itself is missing.
      if (!preference.identityAcceptable) {
        return HttpServerResponse.text("Not Acceptable", {
          status: 406,
          headers: { Vary: "Accept-Encoding" },
        });
      }
      return null;
    });

    const fileInfo = yield* fileSystem
      .stat(filePath)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    if (!fileInfo || fileInfo.type !== "File") {
      const fallback = yield* serveStaticFile(path.resolve(staticRoot, "index.html"));
      return fallback ?? HttpServerResponse.text("Not Found", { status: 404 });
    }

    const response = yield* serveStaticFile(filePath);
    return response ?? HttpServerResponse.text("Internal Server Error", { status: 500 });
  }),
);

const FALLBACK_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#6b728080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-fallback="project-favicon"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z"/></svg>`;

const FALLBACK_SITE_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#6b728080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-fallback="site-favicon"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20M12 2a14.5 14.5 0 0 1 0 20M2 12h20"/></svg>`;
