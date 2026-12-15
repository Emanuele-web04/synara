// FILE: run-artifact-wait.ts
// Purpose: Lets a packaging job run its setup while another job of the same run
//          produces an input (portable-build, mac-icon-catalog), then resolve the
//          one artifact of that name this run attempt must import. The artifact
//          is the signal, never a job name: GitHub's job listing once showed two
//          queued jobs with one name (.github/CI.md).
// Layer: Release/build helper

export interface RunArtifact {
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

export type RunArtifactDecision =
  | { readonly kind: "use"; readonly artifactId: number; readonly reason: string }
  | { readonly kind: "need-jobs" }
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "fail"; readonly reason: string };

export interface RunArtifactState {
  readonly artifactName: string;
  readonly runAttempt: number;
  /** When this attempt started (epoch ms). Required from the second attempt on. */
  readonly attemptStartedAt?: number | undefined;
  /**
   * Every job that can upload the artifact, read only to fail fast and to
   * classify reruns. With several, a producer that ends `skipped` (the icon
   * compile after an exact restore) is not a failure while another can upload.
   */
  readonly producerJobs: readonly string[];
  readonly artifacts: readonly RunArtifact[];
  /** This attempt's job list; omitted until a decision asks for it. */
  readonly jobs?: ApiResult<readonly ReleaseJob[]> | undefined;
}

const fail = (reason: string): RunArtifactDecision => ({ kind: "fail", reason });
const wait = (reason: string): RunArtifactDecision => ({ kind: "wait", reason });
const ids = (artifacts: readonly RunArtifact[]) =>
  artifacts.map((artifact) => artifact.id).join(", ");
const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

function use(artifact: RunArtifact, source: string): RunArtifactDecision {
  if (artifact.expired)
    return fail(
      `${artifact.name} artifact ${artifact.id} (${source}) has expired; re-run all jobs so its producer uploads a new one.`,
    );
  return { kind: "use", artifactId: artifact.id, reason: `artifact ${artifact.id} (${source})` };
}

/**
 * How one producer's entries ended. Pending while any entry may still upload
 * (not completed, or succeeded with its upload not listed yet); skipped when
 * every entry was skipped; failed otherwise. Duplicate names therefore never
 * fail while one of them is still running or succeeded.
 */
function outcome(entries: readonly ReleaseJob[]): "pending" | "skipped" | "failed" {
  if (entries.some((job) => job.status !== "completed" || job.conclusion === "success"))
    return "pending";
  return entries.every((job) => job.conclusion === "skipped") ? "skipped" : "failed";
}

/**
 * Decides from one snapshot of the run whether to import an artifact, keep
 * waiting or fail. It never returns an artifact it cannot attribute:
 *
 * - First attempt: the only artifact that can exist. Two fail closed, so two
 *   producers can never both supply it.
 * - Rerun: an artifact created after this attempt started can only come from
 *   this attempt's producers, so it wins whenever it exists. Otherwise the job
 *   list says whether a producer runs again (wait for its upload, so a full
 *   rerun never mixes attempts) or every producer was carried over by a partial
 *   rerun (import the newest earlier artifact, which one of them uploaded).
 *
 * Job entries only ever fail fast or classify a rerun. Duplicate names make a
 * first attempt wait, never fail; a rerun whose entries for one name disagree
 * fails closed.
 */
export function decideRunArtifact(state: RunArtifactState): RunArtifactDecision {
  if (state.producerJobs.length === 0) throw new Error("A run artifact needs a producer job.");
  const firstAttempt = state.runAttempt === 1;
  const startedAt = state.attemptStartedAt;
  if (!firstAttempt && startedAt === undefined)
    throw new Error("A rerun decision requires the attempt's start time.");
  const name = state.artifactName;
  const artifacts = state.artifacts.filter((artifact) => artifact.name === name);
  const fresh = firstAttempt
    ? artifacts
    : artifacts.filter((artifact) => artifact.createdAt >= startedAt!);
  if (fresh.length > 1)
    return fail(`${fresh.length} ${name} artifacts (${ids(fresh)}) belong to this attempt.`);
  if (fresh[0]) return use(fresh[0], "uploaded by this attempt's producer");

  if (!state.jobs) return { kind: "need-jobs" };
  if (state.jobs.kind === "unavailable")
    return wait(`no artifact yet; job list unavailable (${state.jobs.reason})`);
  const jobs = state.jobs.value;
  const carriedOver = (job: ReleaseJob) =>
    !firstAttempt &&
    job.status === "completed" &&
    job.completedAt !== null &&
    job.completedAt < startedAt!;
  const producers = state.producerJobs.map((producer) => {
    const entries = jobs.filter((job) => job.name === producer);
    return {
      name: producer,
      current: entries.filter((job) => !carriedOver(job)),
      earlier: entries.filter(carriedOver),
    };
  });
  for (const producer of producers)
    if (producer.current.length > 0 && producer.earlier.length > 0)
      return fail(
        `${producer.current.length + producer.earlier.length} jobs are named "${producer.name}", some from an earlier attempt; re-run all jobs.`,
      );

  const current = producers.filter((producer) => producer.current.length > 0);
  const failed = current.filter((producer) => outcome(producer.current) === "failed");
  if (failed.length > 0)
    return fail(
      `${failed
        .map(
          (producer) =>
            `"${producer.name}" completed with ${producer.current.map((job) => job.conclusion ?? "no conclusion").join(", ")}`,
        )
        .join("; ")}; there is no ${name} to import.`,
    );
  const pending = current.filter((producer) => outcome(producer.current) === "pending");
  if (pending.length > 0)
    return wait(
      `no artifact yet; ${pending
        .map(
          (producer) =>
            `"${producer.name}" is ${producer.current.map((job) => job.conclusion ?? job.status).join(", ")}`,
        )
        .join("; ")}`,
    );
  const unlisted = producers.filter(
    (producer) => producer.current.length === 0 && producer.earlier.length === 0,
  );
  if (unlisted.length > 0)
    return wait(`no artifact yet; ${quoted(unlisted.map((producer) => producer.name))} not listed`);

  // Every producer was skipped in this attempt or carried over from an earlier one.
  const earlier = producers.filter((producer) => producer.earlier.length > 0);
  if (earlier.length === 0)
    return fail(
      `${quoted(state.producerJobs)} skipped in this attempt; there is no ${name} to import.`,
    );
  // A partial rerun did not repeat the producers; one of them uploaded the input.
  const carried = earlier.flatMap((producer) => producer.earlier);
  if (
    carried.some((job) => job.conclusion !== "success" && job.conclusion !== "skipped") ||
    carried.every((job) => job.conclusion === "skipped")
  )
    return fail(
      `${quoted(earlier.map((producer) => producer.name))} did not succeed in the attempt this rerun carried over.`,
    );
  const previous = artifacts
    .filter((artifact) => artifact.createdAt < startedAt!)
    .toSorted((a, b) => b.createdAt - a.createdAt);
  if (!previous[0]) return fail(`No ${name} artifact exists from an earlier attempt.`);
  if (previous[1]?.createdAt === previous[0].createdAt)
    return fail(`Earlier ${name} artifacts ${ids(previous)} cannot be ordered.`);
  return use(previous[0], "carried over from an earlier attempt's producer");
}

export interface WaitForRunArtifactOptions {
  readonly artifactName: string;
  readonly runAttempt: number;
  readonly producerJobs: readonly string[];
  readonly attemptStartedAt: () => Promise<ApiResult<number>>;
  readonly listArtifacts: () => Promise<ApiResult<readonly RunArtifact[]>>;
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
 * Polls until decideRunArtifact resolves an artifact ID, and rejects when it
 * fails, when a required API keeps answering with a permanent error, or at the
 * deadline. A failed request is retried with backoff; it never counts as an
 * artifact.
 */
export async function waitForRunArtifact(options: WaitForRunArtifactOptions): Promise<number> {
  const deadline = options.now() + options.timeoutMs;
  const firstAttempt = options.runAttempt === 1;
  let attemptStartedAt: number | undefined;
  // Consecutive polls with a failed request, and permanent errors per endpoint.
  let failedPolls = 0;
  let pollFailed = false;
  const permanentFailures = new Map<string, number>();
  let lastState = "";
  const report = (state: string) => {
    if (state !== lastState) options.log(`[${options.artifactName}-wait] ${state}`);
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
    let decision: RunArtifactDecision | undefined;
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
          artifactName: options.artifactName,
          runAttempt: options.runAttempt,
          attemptStartedAt,
          producerJobs: options.producerJobs,
          artifacts: artifacts.value,
        };
        decision = decideRunArtifact(state);
        if (decision.kind === "need-jobs") {
          const jobs = await options.listJobs();
          // A first attempt reads jobs only to fail fast; a rerun needs them.
          if (jobs.kind === "unavailable") unavailable("this attempt's jobs", jobs, !firstAttempt);
          else permanentFailures.set("this attempt's jobs", 0);
          decision = decideRunArtifact({ ...state, jobs });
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
        `${options.artifactName} was not available within ${Math.round(options.timeoutMs / 60_000)} minutes (${lastState || "no response"}).`,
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

function parseArtifact(value: unknown): RunArtifact | undefined {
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
 * Reads this run's artifacts with one name, this attempt's jobs and this
 * attempt's start through the GitHub REST API. Any response that is not
 * complete and well formed is reported as unavailable.
 */
export function githubRunArtifactApi(config: {
  readonly apiUrl: string;
  readonly repository: string;
  readonly runId: string;
  readonly runAttempt: string;
  readonly artifactName: string;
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
      list(
        `${run}/artifacts?name=${encodeURIComponent(config.artifactName)}`,
        "artifacts",
        parseArtifact,
      ),
    listJobs: () => list(`${run}/attempts/${config.runAttempt}/jobs`, "jobs", parseJob),
  };
}
