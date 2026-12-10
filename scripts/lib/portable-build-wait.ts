// FILE: portable-build-wait.ts
// Purpose: Lets a packaging job run its setup while build_portable builds, then
//          resolve the one portable-build artifact this run attempt must import.
//          The artifact is the signal, never a job name: GitHub's job listing
//          once showed two queued jobs with one name (.github/CI.md).
// Layer: Release/build helper

export const PORTABLE_BUILD_ARTIFACT = "portable-build";

export interface PortableArtifact {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
  /** Epoch milliseconds. */
  readonly createdAt: number;
}

export interface ReleaseJob {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  /** Epoch milliseconds, or null while the job has not completed. */
  readonly completedAt: number | null;
}

export type ApiResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "unavailable"; readonly reason: string; readonly permanent: boolean };

export type PortableBuildDecision =
  | { readonly kind: "use"; readonly artifactId: number; readonly reason: string }
  | { readonly kind: "need-jobs" }
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "fail"; readonly reason: string };

export interface PortableBuildState {
  readonly runAttempt: number;
  /** When this attempt started (epoch ms). Required from the second attempt on. */
  readonly attemptStartedAt?: number | undefined;
  /** The producer's job name, read only to fail fast and to classify reruns. */
  readonly producerJob: string;
  readonly artifacts: readonly PortableArtifact[];
  /** This attempt's job list; omitted until a decision asks for it. */
  readonly jobs?: ApiResult<readonly ReleaseJob[]> | undefined;
}

const fail = (reason: string): PortableBuildDecision => ({ kind: "fail", reason });
const wait = (reason: string): PortableBuildDecision => ({ kind: "wait", reason });
const ids = (artifacts: readonly PortableArtifact[]) =>
  artifacts.map((artifact) => artifact.id).join(", ");

function use(artifact: PortableArtifact, source: string): PortableBuildDecision {
  if (artifact.expired)
    return fail(
      `portable-build artifact ${artifact.id} (${source}) has expired; re-run all jobs so build_portable uploads a new one.`,
    );
  return { kind: "use", artifactId: artifact.id, reason: `artifact ${artifact.id} (${source})` };
}

/**
 * Decides from one snapshot of the run whether to import an artifact, keep
 * waiting or fail. It never returns an artifact it cannot attribute:
 *
 * - First attempt: the only artifact that can exist. Two fail closed.
 * - Rerun: an artifact created after this attempt started can only come from
 *   this attempt's build_portable, so it wins whenever it exists. Otherwise the
 *   job list says whether build_portable runs again (wait for its upload, so a
 *   full rerun never mixes attempts) or was carried over by a partial rerun
 *   (import the newest earlier artifact, which that job uploaded).
 *
 * Job entries only ever fail fast or classify a rerun. Duplicate names make a
 * first attempt wait, never fail; a rerun whose entries disagree fails closed.
 */
export function decidePortableBuild(state: PortableBuildState): PortableBuildDecision {
  const firstAttempt = state.runAttempt === 1;
  const startedAt = state.attemptStartedAt;
  if (!firstAttempt && startedAt === undefined)
    throw new Error("A rerun decision requires the attempt's start time.");
  const artifacts = state.artifacts.filter((artifact) => artifact.name === PORTABLE_BUILD_ARTIFACT);
  const fresh = firstAttempt
    ? artifacts
    : artifacts.filter((artifact) => artifact.createdAt >= startedAt!);
  if (fresh.length > 1)
    return fail(`${fresh.length} portable-build artifacts (${ids(fresh)}) belong to this attempt.`);
  if (fresh[0]) return use(fresh[0], "uploaded by this attempt's build_portable");

  if (!state.jobs) return { kind: "need-jobs" };
  if (state.jobs.kind === "unavailable")
    return wait(`no artifact yet; job list unavailable (${state.jobs.reason})`);
  const producers = state.jobs.value.filter((job) => job.name === state.producerJob);
  if (producers.length === 0) return wait(`no artifact yet; "${state.producerJob}" not listed`);
  const carriedOver = (job: ReleaseJob) =>
    !firstAttempt &&
    job.status === "completed" &&
    job.completedAt !== null &&
    job.completedAt < startedAt!;
  const current = producers.filter((job) => !carriedOver(job));
  const earlier = producers.filter(carriedOver);
  if (current.length > 0 && earlier.length > 0)
    return fail(
      `${producers.length} jobs are named "${state.producerJob}", some from an earlier attempt; re-run all jobs.`,
    );
  if (current.length > 0) {
    if (current.every((job) => job.status === "completed" && job.conclusion !== "success"))
      return fail(
        `"${state.producerJob}" completed with ${current.map((job) => job.conclusion ?? "no conclusion").join(", ")}; there is no portable build to import.`,
      );
    return wait(
      `no artifact yet; "${state.producerJob}" is ${current.map((job) => job.conclusion ?? job.status).join(", ")}`,
    );
  }

  // A partial rerun did not repeat build_portable; its earlier upload is the input.
  if (earlier.some((job) => job.conclusion !== "success"))
    return fail(`"${state.producerJob}" did not succeed in the attempt this rerun carried over.`);
  const previous = artifacts
    .filter((artifact) => artifact.createdAt < startedAt!)
    .toSorted((a, b) => b.createdAt - a.createdAt);
  if (!previous[0]) return fail("No portable-build artifact exists from an earlier attempt.");
  if (previous[1]?.createdAt === previous[0].createdAt)
    return fail(`Earlier portable-build artifacts ${ids(previous)} cannot be ordered.`);
  return use(previous[0], "carried over from an earlier attempt's build_portable");
}

export interface WaitForPortableBuildOptions {
  readonly runAttempt: number;
  readonly producerJob: string;
  readonly attemptStartedAt: () => Promise<ApiResult<number>>;
  readonly listArtifacts: () => Promise<ApiResult<readonly PortableArtifact[]>>;
  readonly listJobs: () => Promise<ApiResult<readonly ReleaseJob[]>>;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (message: string) => void;
}

// A wrong token or a missing run does not heal; three in a row is not a blip.
const PERMANENT_FAILURE_LIMIT = 3;
const MAX_BACKOFF_MS = 60_000;

/**
 * Polls until decidePortableBuild resolves an artifact ID, and rejects when it
 * fails, when a required API keeps answering with a permanent error, or at the
 * deadline. A failed request is retried with backoff; it never counts as an
 * artifact.
 */
export async function waitForPortableBuild(options: WaitForPortableBuildOptions): Promise<number> {
  const deadline = options.now() + options.timeoutMs;
  const firstAttempt = options.runAttempt === 1;
  let attemptStartedAt: number | undefined;
  // Consecutive polls with a failed request, and permanent errors per endpoint.
  let failedPolls = 0;
  let pollFailed = false;
  const permanentFailures = new Map<string, number>();
  let lastState = "";
  const report = (state: string) => {
    if (state !== lastState) options.log(`[portable-build-wait] ${state}`);
    lastState = state;
  };
  const unavailable = (
    what: string,
    result: { readonly reason: string; readonly permanent: boolean },
    required: boolean,
  ) => {
    pollFailed = true;
    const count = required && result.permanent ? (permanentFailures.get(what) ?? 0) + 1 : 0;
    permanentFailures.set(what, count);
    if (count >= PERMANENT_FAILURE_LIMIT) throw new Error(`Cannot read ${what}: ${result.reason}.`);
    report(`${what} unavailable (${result.reason}); retrying`);
  };
  for (;;) {
    let decision: PortableBuildDecision | undefined;
    pollFailed = false;
    if (!firstAttempt && attemptStartedAt === undefined) {
      const started = await options.attemptStartedAt();
      if (started.kind === "ok") attemptStartedAt = started.value;
      else unavailable("this run attempt", started, true);
    }
    if (firstAttempt || attemptStartedAt !== undefined) {
      const artifacts = await options.listArtifacts();
      if (artifacts.kind === "unavailable") unavailable("this run's artifacts", artifacts, true);
      else {
        permanentFailures.set("this run's artifacts", 0);
        const state = {
          runAttempt: options.runAttempt,
          attemptStartedAt,
          producerJob: options.producerJob,
          artifacts: artifacts.value,
        };
        decision = decidePortableBuild(state);
        if (decision.kind === "need-jobs") {
          const jobs = await options.listJobs();
          // A first attempt reads jobs only to fail fast; a rerun needs them.
          if (jobs.kind === "unavailable") unavailable("this attempt's jobs", jobs, !firstAttempt);
          else permanentFailures.set("this attempt's jobs", 0);
          decision = decidePortableBuild({ ...state, jobs });
        }
      }
    }
    if (decision?.kind === "use") {
      report(`importing ${decision.reason}`);
      return decision.artifactId;
    }
    if (decision?.kind === "fail") throw new Error(decision.reason);
    if (decision?.kind === "wait") report(decision.reason);
    failedPolls = pollFailed ? failedPolls + 1 : 0;
    const delay =
      failedPolls === 0
        ? options.pollIntervalMs
        : Math.min(options.pollIntervalMs * 2 ** (failedPolls - 1), MAX_BACKOFF_MS);
    if (options.now() + delay > deadline)
      throw new Error(
        `The portable build was not available within ${Math.round(options.timeoutMs / 60_000)} minutes (${lastState || "no response"}).`,
      );
    await options.sleep(delay);
  }
}

type Fetch = (
  url: string,
  init: { readonly headers: Record<string, string>; readonly signal: AbortSignal },
) => Promise<Response>;

const malformed = { kind: "unavailable", reason: "malformed response", permanent: false } as const;

function timestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseArtifact(value: unknown): PortableArtifact | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, name, expired, created_at } = value as Record<string, unknown>;
  const createdAt = timestamp(created_at);
  if (!Number.isSafeInteger(id) || (id as number) <= 0) return undefined;
  if (typeof name !== "string" || typeof expired !== "boolean" || createdAt === undefined)
    return undefined;
  return { id: id as number, name, expired, createdAt };
}

function parseJob(value: unknown): ReleaseJob | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { name, status, conclusion, completed_at } = value as Record<string, unknown>;
  if (typeof name !== "string" || typeof status !== "string") return undefined;
  if (conclusion !== null && typeof conclusion !== "string") return undefined;
  const completedAt = completed_at == null ? null : timestamp(completed_at);
  if (completedAt === undefined) return undefined;
  return { name, status, conclusion, completedAt };
}

/**
 * Reads this run's portable-build artifacts, this attempt's jobs and this
 * attempt's start through the GitHub REST API. Any response that is not
 * complete and well formed is reported as unavailable.
 */
export function githubPortableBuildApi(config: {
  readonly apiUrl: string;
  readonly repository: string;
  readonly runId: string;
  readonly runAttempt: string;
  readonly token: string;
  readonly fetch: Fetch;
  readonly requestTimeoutMs?: number;
}) {
  const run = `${config.apiUrl}/repos/${config.repository}/actions/runs/${config.runId}`;
  const get = async (url: string): Promise<ApiResult<Record<string, unknown>>> => {
    let response: Response;
    try {
      response = await config.fetch(url, {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${config.token}`,
          "x-github-api-version": "2022-11-28",
        },
        signal: AbortSignal.timeout(config.requestTimeoutMs ?? 30_000),
      });
    } catch (error) {
      return { kind: "unavailable", reason: `request failed: ${String(error)}`, permanent: false };
    }
    if (!response.ok)
      return {
        kind: "unavailable",
        reason: `HTTP ${response.status}`,
        permanent: response.status === 401 || response.status === 404,
      };
    try {
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null) return malformed;
      return { kind: "ok", value: body as Record<string, unknown> };
    } catch {
      return malformed;
    }
  };
  const list = async <T>(
    url: string,
    key: string,
    parse: (value: unknown) => T | undefined,
  ): Promise<ApiResult<readonly T[]>> => {
    const items: T[] = [];
    for (let page = 1; ; page += 1) {
      const result = await get(`${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (result.kind === "unavailable") return result;
      const { total_count: total, [key]: entries } = result.value;
      if (typeof total !== "number" || !Array.isArray(entries)) return malformed;
      for (const entry of entries) {
        const item = parse(entry);
        if (item === undefined)
          return { kind: "unavailable", reason: `malformed ${key} entry`, permanent: false };
        items.push(item);
      }
      if (items.length >= total || entries.length === 0) return { kind: "ok", value: items };
    }
  };
  return {
    attemptStartedAt: async (): Promise<ApiResult<number>> => {
      const result = await get(`${run}/attempts/${config.runAttempt}`);
      if (result.kind === "unavailable") return result;
      const startedAt = timestamp(result.value.run_started_at);
      if (String(result.value.run_attempt) !== config.runAttempt || startedAt === undefined)
        return malformed;
      return { kind: "ok", value: startedAt };
    },
    listArtifacts: () =>
      list(`${run}/artifacts?name=${PORTABLE_BUILD_ARTIFACT}`, "artifacts", parseArtifact),
    listJobs: () => list(`${run}/attempts/${config.runAttempt}/jobs`, "jobs", parseJob),
  };
}
