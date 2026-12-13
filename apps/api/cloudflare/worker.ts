import { Container } from "@cloudflare/containers";
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { ARTIFACT_SITE_ORIGIN } from "../src/artifactSite";

// Only these billing bindings cross from Worker storage into the API process.
// Their values are never returned by the public Worker or written to logs.
const POLAR_BINDINGS = [
  "POLAR_BILLING_ENABLED",
  "POLAR_ENVIRONMENT",
  "POLAR_PRODUCTION_PAYMENTS_ENABLED",
  "POLAR_REMOTE_ACCESS_ENFORCED",
  "POLAR_PROFILE_ACCESS_ENFORCED",
  "POLAR_RETURN_ORIGINS",
  "POLAR_ACCESS_TOKEN",
  "POLAR_WEBHOOK_SECRET",
  "POLAR_ORGANIZATION_ID",
  "POLAR_MONTHLY_PRODUCT_ID",
  "POLAR_YEARLY_PRODUCT_ID",
  "POLAR_DESKTOP_BENEFIT_ID",
  "POLAR_CHECKOUT_SUCCESS_URL",
  "POLAR_PORTAL_RETURN_URL",
  "POLAR_EXPECTED_CURRENCY",
  "POLAR_EXPECTED_MONTHLY_AMOUNT_MINOR",
  "POLAR_EXPECTED_YEARLY_AMOUNT_MINOR",
  "POLAR_EXPECTED_TAX_BEHAVIOR",
] as const;
const ARTIFACT_R2_BINDINGS = [
  "ARTIFACT_R2_MODE",
  "ARTIFACT_R2_ENDPOINT",
  "ARTIFACT_R2_BUCKET",
  "ARTIFACT_R2_ACCESS_KEY_ID",
  "ARTIFACT_R2_SECRET_ACCESS_KEY",
] as const;
const RUNTIME_CONFIG_KEY = "account-api-runtime-config-sha256";
const RUNTIME_STOP_TIMEOUT_MS = 15_000;
const CONTAINER_RETRY_HEADER = "x-synara-container-retry";
const CONTAINER_FAILURE_HEADER = "x-synara-container-failure";
const CONTAINER_RETRY_READINESS_TIMEOUT_MS = 2_500;
const INSTANCE_PATH = "/api/v1/instance";

// Optional API features use the same secret names as the existing Bun service.
type OptionalSecrets = Partial<
  Record<
    | (typeof POLAR_BINDINGS)[number]
    | (typeof ARTIFACT_R2_BINDINGS)[number]
    | "API_SIGNING_KEY_PREVIOUS"
    | "WORKOS_IDENTITY_MAP"
    | "PROFILE_PROXY_SECRET"
    | "ACCOUNT_ACTIVITY_HMAC_KEY"
    | "CLOUDFLARE_ACCOUNT_ID"
    | "CLOUDFLARE_ZONE_ID"
    | "CLOUDFLARE_API_TOKEN"
    | "CLOUDFLARE_TUNNEL_DOMAIN"
    | "REMOTE_TEST_USER_IDS"
    | "REMOTE_TEST_ADDITIONAL_USER_IDS"
    | "REMOTE_BETA_ACCESS_ENABLED"
    | "SYNARA_API_PERF"
    | "S3_ENDPOINT"
    | "S3_BUCKET"
    | "S3_ACCESS_KEY_ID"
    | "S3_SECRET_ACCESS_KEY"
    | "S3_PUBLIC_BASE_URL"
    | "S3_REGION"
    | "APNS_PRIVATE_KEY"
    | "APNS_KEY_ID"
    | "APNS_PRODUCTION_PRIVATE_KEY"
    | "APNS_PRODUCTION_KEY_ID"
    | "APNS_TEAM_ID"
    | "APNS_BUNDLE_ID"
    | "APNS_ENVIRONMENT",
    string
  >
>;

export class AccountApi extends Container<Cloudflare.Env & OptionalSecrets> {
  override defaultPort = 8788;
  override sleepAfter = "30m";
  override enableInternet = true;
  // Observe restarts without logging the runtime environment or its credentials.
  override onStart() {
    // A (re)started process may describe itself differently; never serve its predecessor's answer.
    this.instanceGeneration += 1;
    this.instanceCache = undefined;
    console.info("[account-api] Container started");
  }
  override envVars = {
    NODE_ENV: "production",
    IDENTITY_PROVIDER: "workos",
    PORT: "8788",
    TRUSTED_PROXY_HOPS: "1",
    DATABASE_URL: this.env.DATABASE_URL,
    WORKOS_API_KEY: this.env.WORKOS_API_KEY,
    WORKOS_CLIENT_ID: this.env.WORKOS_CLIENT_ID,
    ACCOUNT_BASE_URL: this.env.ACCOUNT_BASE_URL,
    API_PUBLIC_URL: this.env.API_PUBLIC_URL,
    ARTIFACT_PUBLIC_ORIGIN: ARTIFACT_SITE_ORIGIN,
    API_SIGNING_KEY: this.env.API_SIGNING_KEY,
    POLAR_BILLING_ENABLED: this.env.POLAR_BILLING_ENABLED ?? "false",
    POLAR_PRODUCTION_PAYMENTS_ENABLED: this.env.POLAR_PRODUCTION_PAYMENTS_ENABLED ?? "false",
    POLAR_REMOTE_ACCESS_ENFORCED: this.env.POLAR_REMOTE_ACCESS_ENFORCED ?? "false",
    POLAR_PROFILE_ACCESS_ENFORCED: this.env.POLAR_PROFILE_ACCESS_ENFORCED ?? "false",
    ...Object.fromEntries(
      // Empty configured values must reach the API's strict parser, not become defaults.
      [...POLAR_BINDINGS, ...ARTIFACT_R2_BINDINGS].flatMap((key) =>
        this.env[key] !== undefined ? [[key, this.env[key]]] : [],
      ),
    ),
    ...Object.fromEntries(
      (
        [
          "API_SIGNING_KEY_PREVIOUS",
          "WORKOS_IDENTITY_MAP",
          "PROFILE_PROXY_SECRET",
          "ACCOUNT_ACTIVITY_HMAC_KEY",
          "CLOUDFLARE_ACCOUNT_ID",
          "CLOUDFLARE_ZONE_ID",
          "CLOUDFLARE_API_TOKEN",
          "CLOUDFLARE_TUNNEL_DOMAIN",
          "REMOTE_TEST_USER_IDS",
          "REMOTE_BETA_ACCESS_ENABLED",
          // Opt-in request timings; unset keeps the API uninstrumented.
          "SYNARA_API_PERF",
          "S3_ENDPOINT",
          "S3_BUCKET",
          "S3_ACCESS_KEY_ID",
          "S3_SECRET_ACCESS_KEY",
          "S3_PUBLIC_BASE_URL",
          "S3_REGION",
          "APNS_PRIVATE_KEY",
          "APNS_KEY_ID",
          "APNS_PRODUCTION_PRIVATE_KEY",
          "APNS_PRODUCTION_KEY_ID",
          "APNS_TEAM_ID",
          "APNS_BUNDLE_ID",
          "APNS_ENVIRONMENT",
        ] as const
      ).flatMap((key) => (this.env[key] ? [[key, this.env[key]]] : [])),
    ),
    // Add trial users without replacing an existing, write-only Worker secret.
    ...(this.env.REMOTE_TEST_ADDITIONAL_USER_IDS
      ? {
          REMOTE_TEST_USER_IDS: [
            this.env.REMOTE_TEST_USER_IDS,
            this.env.REMOTE_TEST_ADDITIONAL_USER_IDS,
          ]
            .filter(Boolean)
            .join(","),
        }
      : {}),
  };

  private runtimeConfiguration: Promise<void> | undefined;
  private retryReadiness: Promise<void> | undefined;
  private fingerprint: string | undefined;
  /**
   * `GET /api/v1/instance` is a pure function of the running process's
   * configuration, and released desktops poll it every 15 s. Keep the last 200
   * body the running process returned, tied to its configuration fingerprint,
   * so those polls stop waking the container. `onStart` drops it.
   */
  private instanceCache:
    | { fingerprint: string; body: ArrayBuffer; contentType: string }
    | undefined;
  private instanceGeneration = 0;

  private runtimeFingerprint(): string {
    this.fingerprint ??= createHash("sha256")
      .update(
        JSON.stringify(
          Object.entries(this.envVars).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        ),
      )
      .digest("hex");
    return this.fingerprint;
  }

  private ensureRuntimeConfiguration(): Promise<void> {
    if (!this.runtimeConfiguration) {
      this.runtimeConfiguration = (async () => {
        const fingerprint = this.runtimeFingerprint();
        const previous = await this.ctx.storage.get<string>(RUNTIME_CONFIG_KEY);
        if (previous === fingerprint) return;

        // A warm container keeps its old process environment across Worker updates.
        // Never forward admission to that process while its billing policy is unknown.
        const container = this.ctx.container;
        if (container?.running) {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              (async () => {
                const stopped = container.monitor().catch(() => {});
                await this.stop("SIGTERM");
                await stopped;
                if (container.running) throw new Error("API runtime configuration is not ready");
              })(),
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => reject(new Error("API runtime configuration is not ready")),
                  RUNTIME_STOP_TIMEOUT_MS,
                );
              }),
            ]);
          } finally {
            clearTimeout(timeout);
          }
        }
        // The existing SDK bounds startup and port readiness; persist only a ready process.
        await this.startAndWaitForPorts();
        await this.ctx.storage.put(RUNTIME_CONFIG_KEY, fingerprint);
      })().catch((error) => {
        this.runtimeConfiguration = undefined;
        throw error;
      });
    }
    return this.runtimeConfiguration;
  }

  private checkRetryReadiness(): Promise<void> {
    // The old instance can still be marked running while its port is being replaced.
    // Concurrent retries share the check, which has its own deadline.
    this.retryReadiness ??= this.startAndWaitForPorts({
      cancellationOptions: {
        abort: AbortSignal.timeout(CONTAINER_RETRY_READINESS_TIMEOUT_MS),
      },
    }).finally(() => {
      this.retryReadiness = undefined;
    });
    return this.retryReadiness;
  }

  override async fetch(request: Request): Promise<Response> {
    const retrying = request.headers.has(CONTAINER_RETRY_HEADER);
    if (retrying) {
      const headers = new Headers(request.headers);
      headers.delete(CONTAINER_RETRY_HEADER);
      request = new Request(request, { headers });
    }
    try {
      await this.ensureRuntimeConfiguration();
      if (retrying) {
        request.signal.throwIfAborted();
        await this.checkRetryReadiness();
        request.signal.throwIfAborted();
      } else if (!this.ctx.container?.running) {
        // A matching stored config does not prove a process survived sleep or a crash.
        try {
          await this.startAndWaitForPorts();
        } catch (error) {
          // Do not reuse a historical readiness claim after a failed restart.
          this.runtimeConfiguration = undefined;
          await this.ctx.storage.delete(RUNTIME_CONFIG_KEY);
          throw error;
        }
      }
    } catch (error) {
      if (isRefreshRequest(request)) return refreshNotAttempted();
      throw error;
    }
    if (!isInstanceRequest(request)) {
      if (request.method !== "HEAD") return super.fetch(request);
      const response = await super.fetch(request);
      // Workerd drops HEAD response bodies when forwarding across the stub.
      if (response.status === 500 && isPlainText(response)) {
        return new Response(null, {
          status: 500,
          headers: {
            "Content-Type": "text/plain",
            [CONTAINER_FAILURE_HEADER]: await classifySdk500(response),
          },
        });
      }
      return response;
    }

    const fingerprint = this.runtimeFingerprint();
    const cached = this.instanceCache;
    if (cached?.fingerprint === fingerprint) {
      // Today every poll keeps the container awake; preserve that sleep behavior.
      this.renewActivityTimeout();
      return new Response(cached.body.slice(0), {
        status: 200,
        headers: { "Content-Type": cached.contentType, "Cache-Control": "no-store" },
      });
    }
    const generation = this.instanceGeneration;
    const response = await super.fetch(request);
    const contentType = response.headers.get("content-type");
    if (response.status !== 200 || !contentType?.toLowerCase().startsWith("application/json")) {
      return response;
    }
    const body = await response.arrayBuffer();
    // A restart while this request was in flight makes its answer stale.
    if (generation === this.instanceGeneration && this.ctx.container?.running) {
      this.instanceCache = { fingerprint, body: body.slice(0), contentType };
    }
    return new Response(body, response);
  }
}

function isInstanceRequest(request: Request): boolean {
  return request.method === "GET" && new URL(request.url).pathname === INSTANCE_PATH;
}

function isRefreshRequest(request: Request): boolean {
  return request.method === "POST" && new URL(request.url).pathname === "/api/v1/auth/refresh";
}

/**
 * Up to here the API process has not seen the request, so its refresh token
 * provably never reached the identity provider. Answer with the API's own
 * pre-dispatch refusal, which released desktops treat as "keep the token and
 * renew later"; the generic 503 below reads to them as an uncertain refresh.
 * A failure after forwarding has an unknown outcome and never gets this answer.
 */
function refreshNotAttempted(): Response {
  console.error("[account-api] Container unavailable");
  return Response.json(
    {
      error: "refresh_not_attempted",
      message: "Account service temporarily unavailable — the refresh was not attempted",
    },
    { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "5" } },
  );
}

function isPlainText(response: Response): boolean {
  return (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === "text/plain"
  );
}

async function classifySdk500(response: Response) {
  // @cloudflare/containers 0.3.7 wraps exceptions from the TCP proxy in these responses.
  const detail = await response.text().catch(() => undefined);
  if (detail === "Container suddenly disconnected, try again") return "container_disconnected";
  if (detail?.startsWith("Failed to start container:")) return "container_startup_error";
  if (detail?.startsWith("Error proxying request to container:")) return "container_proxy_error";
  return "container_http_error";
}

async function forwardToContainer(
  request: Request,
  headers: Headers,
  namespace: Cloudflare.Env["ACCOUNT_API"],
) {
  let response: Response;
  try {
    // Keep the process-local rate limits shared and create a fresh stub after a failure.
    response = await namespace.getByName("account-api").fetch(new Request(request, { headers }));
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      if ("overloaded" in error && error.overloaded === true) return "durable_object_overloaded";
      if ("retryable" in error && error.retryable === true) return "durable_object_retryable";
    }
    return "durable_object_error";
  }

  // The SDK can return raw errors. Preserve application JSON, streams and upgrades.
  if (!isPlainText(response)) return response;
  switch (response.status) {
    case 429:
    case 503:
      void response.body?.cancel().catch(() => {});
      return response.status === 429 ? "container_throttled" : "container_unavailable";
    case 500: {
      if (request.method === "HEAD") {
        const failure = response.headers.get(CONTAINER_FAILURE_HEADER);
        switch (failure) {
          case "container_disconnected":
          case "container_startup_error":
          case "container_proxy_error":
          case "container_http_error":
            return failure;
        }
      }
      return classifySdk500(response);
    }
    default:
      return response;
  }
}

export default {
  async fetch(request, env) {
    const headers = new Headers(request.headers);
    // Replace caller-supplied proxy chains at the Cloudflare ingress boundary.
    headers.delete("x-forwarded-for");
    headers.delete(CONTAINER_RETRY_HEADER);
    // Cross-account subrequests have a shared Cloudflare IP. Only our legacy
    // relay may supply the original client address, for rate limiting only.
    const expected = new TextEncoder().encode(env.MIGRATION_PROXY_SECRET ?? "");
    const supplied = new TextEncoder().encode(headers.get("x-synara-migration-secret") ?? "");
    const relayIp = headers.get("x-synara-client-ip");
    const trustedRelay =
      expected.length > 0 &&
      expected.length === supplied.length &&
      timingSafeEqual(expected, supplied);
    const ip = trustedRelay && relayIp && isIP(relayIp) ? relayIp : headers.get("cf-connecting-ip");
    headers.delete("x-synara-migration-secret");
    headers.delete("x-synara-client-ip");
    if (ip && isIP(ip)) headers.set("x-forwarded-for", ip);
    let result = await forwardToContainer(request, headers, env.ACCOUNT_API);
    // Delivery can be uncertain. Replay only reads, and keep upgrades single-attempt.
    if (
      (result === "durable_object_retryable" ||
        result === "container_disconnected" ||
        result === "container_proxy_error") &&
      (request.method === "GET" || request.method === "HEAD") &&
      !request.headers.has("upgrade") &&
      !request.signal.aborted
    ) {
      console.warn("[account-api] Retrying container request", { failure: result });
      if (result === "container_proxy_error") headers.set(CONTAINER_RETRY_HEADER, "1");
      result = await forwardToContainer(request, headers, env.ACCOUNT_API);
    }
    if (typeof result !== "string") return result;

    // Startup and proxy failures can contain connection details.
    console.error("[account-api] Container unavailable", { failure: result });
    return Response.json(
      { error: "internal_error", message: "Account service temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } },
    );
  },
} satisfies ExportedHandler<Cloudflare.Env & { MIGRATION_PROXY_SECRET?: string }>;
