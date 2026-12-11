import { describe, expect, it } from "vitest";

import {
  decideRunArtifact,
  githubRunArtifactApi,
  waitForRunArtifact,
  type ApiResult,
  type ReleaseJob,
  type RunArtifact,
  type RunArtifactState,
} from "./run-artifact-wait.ts";

const PRODUCER = "Build portable JavaScript";
// Attempt 1 ran from minute 0; attempt 2 started at minute 60.
const minute = (n: number) => n * 60_000;
const ATTEMPT_2 = minute(60);

const artifact = (id: number, createdAt: number, expired = false): RunArtifact => ({
  id,
  name: "portable-build",
  expired,
  createdAt,
});
const job = (
  status: string,
  conclusion: string | null = null,
  completedAt: number | null = null,
  name = PRODUCER,
): ReleaseJob => ({ name, status, conclusion, completedAt });
const ok = <T>(value: T): ApiResult<T> => ({ kind: "ok", value });
const unavailable = <T>(reason: string, permanent = false): ApiResult<T> => ({
  kind: "unavailable",
  reason,
  permanent,
});

const first = (
  artifacts: RunArtifact[],
  jobs?: ApiResult<readonly ReleaseJob[]>,
): RunArtifactState => ({
  artifactName: "portable-build",
  runAttempt: 1,
  producerJobs: [PRODUCER],
  artifacts,
  jobs,
});
const rerun = (
  artifacts: RunArtifact[],
  jobs?: ApiResult<readonly ReleaseJob[]>,
): RunArtifactState => ({
  artifactName: "portable-build",
  runAttempt: 2,
  attemptStartedAt: ATTEMPT_2,
  producerJobs: [PRODUCER],
  artifacts,
  jobs,
});

describe("decideRunArtifact with one producer (portable-build)", () => {
  it("waits on a first attempt with no artifact yet, reading jobs only then", () => {
    expect(decideRunArtifact(first([]))).toEqual({ kind: "need-jobs" });
    expect(decideRunArtifact(first([], ok([job("in_progress")])))).toMatchObject({
      kind: "wait",
    });
    expect(decideRunArtifact(first([], ok([])))).toMatchObject({ kind: "wait" });
    // The producer succeeded but its upload is not listed yet.
    expect(
      decideRunArtifact(first([], ok([job("completed", "success", minute(3))]))),
    ).toMatchObject({ kind: "wait" });
  });

  it("imports the artifact on a first attempt without reading jobs", () => {
    expect(decideRunArtifact(first([artifact(7, minute(3))]))).toMatchObject({
      kind: "use",
      artifactId: 7,
    });
  });

  it("fails closed on two artifacts in a first attempt", () => {
    expect(
      decideRunArtifact(first([artifact(7, minute(3)), artifact(8, minute(3))])),
    ).toMatchObject({ kind: "fail" });
  });

  it("ignores artifacts with another name", () => {
    const other = { ...artifact(9, minute(3)), name: "portable-build-extra" };
    expect(decideRunArtifact(first([other]))).toEqual({ kind: "need-jobs" });
  });

  it("imports the earlier artifact when a partial rerun carried build_portable over", () => {
    const state = rerun(
      [artifact(7, minute(3))],
      ok([job("completed", "success", minute(4)), job("queued", null, null, "Build macOS x64")]),
    );
    expect(decideRunArtifact({ ...state, jobs: undefined })).toEqual({ kind: "need-jobs" });
    expect(decideRunArtifact(state)).toMatchObject({ kind: "use", artifactId: 7 });
  });

  it("picks the newest earlier artifact after several full attempts", () => {
    const state = {
      ...rerun(
        [artifact(7, minute(3)), artifact(12, minute(63))],
        ok([job("completed", "success", minute(64))]),
      ),
      runAttempt: 3,
      attemptStartedAt: minute(120),
    };
    expect(decideRunArtifact(state)).toMatchObject({ kind: "use", artifactId: 12 });
  });

  it("waits for this attempt's upload on a full rerun with only the old artifact", () => {
    for (const producer of [
      job("queued"),
      job("in_progress"),
      // Finished in this attempt, upload not listed yet.
      job("completed", "success", minute(64)),
    ])
      expect(decideRunArtifact(rerun([artifact(7, minute(3))], ok([producer])))).toMatchObject({
        kind: "wait",
      });
  });

  it("imports this attempt's artifact on a full rerun, never the old one", () => {
    const state = rerun([artifact(7, minute(3)), artifact(12, minute(63))]);
    // The new upload is attributable without the job list.
    expect(decideRunArtifact(state)).toMatchObject({ kind: "use", artifactId: 12 });
    // Even if the job list is unreadable or ambiguous.
    expect(
      decideRunArtifact({
        ...state,
        jobs: ok([job("completed", "success", minute(4)), job("in_progress")]),
      }),
    ).toMatchObject({ kind: "use", artifactId: 12 });
    expect(
      decideRunArtifact(rerun([artifact(12, minute(63)), artifact(13, minute(64))])),
    ).toMatchObject({ kind: "fail" });
  });

  it.each(["failure", "cancelled", "skipped", "timed_out", null])(
    "fails fast when the producer completes with %s",
    (conclusion) => {
      expect(
        decideRunArtifact(first([], ok([job("completed", conclusion, minute(3))]))),
      ).toMatchObject({ kind: "fail" });
      expect(
        decideRunArtifact(
          rerun([artifact(7, minute(3))], ok([job("completed", conclusion, minute(63))])),
        ),
      ).toMatchObject({ kind: "fail" });
      // A carried-over producer that did not succeed cannot vouch for an old upload.
      expect(
        decideRunArtifact(
          rerun([artifact(7, minute(3))], ok([job("completed", conclusion, minute(4))])),
        ),
      ).toMatchObject({ kind: "fail" });
    },
  );

  it("never fails a first attempt on duplicate job names", () => {
    for (const jobs of [
      [job("queued"), job("queued")],
      [job("completed", "failure", minute(3)), job("in_progress")],
      [job("completed", "success", minute(3)), job("completed", "failure", minute(3))],
    ])
      expect(decideRunArtifact(first([], ok(jobs)))).toMatchObject({ kind: "wait" });
    expect(
      decideRunArtifact(first([artifact(7, minute(3))], ok([job("queued"), job("queued")]))),
    ).toMatchObject({ kind: "use", artifactId: 7 });
  });

  it("classifies duplicate job names on a rerun only when they agree", () => {
    const old = [artifact(7, minute(3))];
    // Both entries belong to this attempt: wait for its upload.
    expect(decideRunArtifact(rerun(old, ok([job("queued"), job("queued")])))).toMatchObject({
      kind: "wait",
    });
    // Both carried over successfully: nothing in this attempt can upload.
    expect(
      decideRunArtifact(
        rerun(
          old,
          ok([job("completed", "success", minute(4)), job("completed", "success", minute(4))]),
        ),
      ),
    ).toMatchObject({ kind: "use", artifactId: 7 });
    // One old, one current: ambiguous, so fail closed instead of guessing.
    expect(
      decideRunArtifact(rerun(old, ok([job("completed", "success", minute(4)), job("queued")]))),
    ).toMatchObject({ kind: "fail", reason: expect.stringContaining("re-run all jobs") });
  });

  it("fails on an expired artifact instead of falling back to another", () => {
    expect(decideRunArtifact(first([artifact(7, minute(3), true)]))).toMatchObject({
      kind: "fail",
      reason: expect.stringContaining("expired"),
    });
    expect(
      decideRunArtifact(
        rerun(
          [artifact(5, minute(1)), artifact(7, minute(3), true)],
          ok([job("completed", "success", minute(4))]),
        ),
      ),
    ).toMatchObject({ kind: "fail", reason: expect.stringContaining("expired") });
  });

  it("fails a partial rerun that has no earlier artifact or cannot order them", () => {
    const carried = ok([job("completed", "success", minute(4))]);
    expect(decideRunArtifact(rerun([], carried))).toMatchObject({ kind: "fail" });
    expect(
      decideRunArtifact(rerun([artifact(7, minute(3)), artifact(8, minute(3))], carried)),
    ).toMatchObject({ kind: "fail" });
  });

  it("waits, never imports, when the job list is unavailable", () => {
    expect(decideRunArtifact(first([], unavailable("HTTP 502")))).toMatchObject({
      kind: "wait",
    });
    expect(
      decideRunArtifact(rerun([artifact(7, minute(3))], unavailable("HTTP 502"))),
    ).toMatchObject({ kind: "wait" });
  });

  it("refuses a rerun decision without the attempt's start", () => {
    expect(() => decideRunArtifact({ ...rerun([]), attemptStartedAt: undefined })).toThrow(
      "start time",
    );
  });

  it("refuses a decision without a producer", () => {
    expect(() => decideRunArtifact({ ...first([]), producerJobs: [] })).toThrow("producer");
  });
});

// The macOS icon catalog has two producers: the Linux restore uploads it on an
// exact hit (the compile is then skipped), the compile uploads it after a miss.
const RESTORE = "Restore macOS icon";
const COMPILE = "Compile macOS icon";
const icon = (id: number, createdAt: number, expired = false): RunArtifact => ({
  ...artifact(id, createdAt, expired),
  name: "mac-icon-catalog",
});
const restoreJob = (status: string, conclusion: string | null = null, at: number | null = null) =>
  job(status, conclusion, at, RESTORE);
const compileJob = (status: string, conclusion: string | null = null, at: number | null = null) =>
  job(status, conclusion, at, COMPILE);
const iconFirst = (
  artifacts: RunArtifact[],
  jobs?: ApiResult<readonly ReleaseJob[]>,
): RunArtifactState => ({
  artifactName: "mac-icon-catalog",
  runAttempt: 1,
  producerJobs: [RESTORE, COMPILE],
  artifacts,
  jobs,
});
const iconRerun = (
  artifacts: RunArtifact[],
  jobs?: ApiResult<readonly ReleaseJob[]>,
): RunArtifactState => ({
  ...iconFirst(artifacts, jobs),
  runAttempt: 2,
  attemptStartedAt: ATTEMPT_2,
});

describe("decideRunArtifact with two producers (mac-icon-catalog)", () => {
  it("imports the restored catalog on an exact hit without reading jobs", () => {
    expect(decideRunArtifact(iconFirst([icon(5, minute(2))]))).toMatchObject({
      kind: "use",
      artifactId: 5,
    });
    // A portable-build artifact never stands in for the catalog.
    expect(decideRunArtifact(iconFirst([artifact(7, minute(3))]))).toEqual({
      kind: "need-jobs",
    });
  });

  it("fails closed when both producers uploaded a catalog", () => {
    expect(decideRunArtifact(iconFirst([icon(5, minute(2)), icon(6, minute(3))]))).toMatchObject({
      kind: "fail",
    });
  });

  it("waits while either producer may still upload", () => {
    for (const jobs of [
      [],
      [restoreJob("queued")],
      [restoreJob("in_progress")],
      // Hit: upload not listed yet, compile skipped.
      [
        restoreJob("completed", "success", minute(2)),
        compileJob("completed", "skipped", minute(2)),
      ],
      // Miss: the compile is created only after the restore.
      [restoreJob("completed", "success", minute(2))],
      [restoreJob("completed", "success", minute(2)), compileJob("queued")],
      [
        restoreJob("completed", "success", minute(2)),
        compileJob("completed", "success", minute(3)),
      ],
    ])
      expect(decideRunArtifact(iconFirst([], ok(jobs)))).toMatchObject({ kind: "wait" });
  });

  it.each(["failure", "cancelled", "timed_out", null])(
    "fails fast when either producer completes with %s",
    (conclusion) => {
      // A failed restore skips the compile; neither will upload.
      expect(
        decideRunArtifact(
          iconFirst(
            [],
            ok([
              restoreJob("completed", conclusion, minute(2)),
              compileJob("completed", "skipped", minute(2)),
            ]),
          ),
        ),
      ).toMatchObject({ kind: "fail", reason: expect.stringContaining(RESTORE) });
      // A miss whose compile failed or never got a runner.
      expect(
        decideRunArtifact(
          iconFirst(
            [],
            ok([
              restoreJob("completed", "success", minute(2)),
              compileJob("completed", conclusion, minute(17)),
            ]),
          ),
        ),
      ).toMatchObject({ kind: "fail", reason: expect.stringContaining(COMPILE) });
    },
  );

  it("fails when every producer was skipped", () => {
    expect(
      decideRunArtifact(
        iconFirst(
          [],
          ok([
            restoreJob("completed", "skipped", minute(1)),
            compileJob("completed", "skipped", minute(1)),
          ]),
        ),
      ),
    ).toMatchObject({ kind: "fail" });
  });

  it("imports the carried-over catalog when a partial rerun repeats neither producer", () => {
    // Hit in attempt 1: the restore uploaded, the compile was skipped.
    expect(
      decideRunArtifact(
        iconRerun(
          [icon(5, minute(2))],
          ok([
            restoreJob("completed", "success", minute(2)),
            compileJob("completed", "skipped", minute(2)),
          ]),
        ),
      ),
    ).toMatchObject({ kind: "use", artifactId: 5 });
    // Miss in attempt 1: the compile uploaded.
    expect(
      decideRunArtifact(
        iconRerun(
          [icon(6, minute(4))],
          ok([
            restoreJob("completed", "success", minute(2)),
            compileJob("completed", "success", minute(4)),
          ]),
        ),
      ),
    ).toMatchObject({ kind: "use", artifactId: 6 });
  });

  it("waits for this attempt's compile when a rerun repeats only that producer", () => {
    const jobs = ok([restoreJob("completed", "success", minute(2)), compileJob("queued")]);
    expect(decideRunArtifact(iconRerun([], jobs))).toMatchObject({ kind: "wait" });
    expect(decideRunArtifact(iconRerun([icon(12, minute(63))], jobs))).toMatchObject({
      kind: "use",
      artifactId: 12,
    });
  });

  it("refuses a carried-over attempt in which a producer failed", () => {
    for (const [restore, compile] of [
      ["success", "failure"],
      ["failure", "skipped"],
      ["skipped", "skipped"],
      ["cancelled", "skipped"],
    ] as const)
      expect(
        decideRunArtifact(
          iconRerun(
            [icon(5, minute(2))],
            ok([
              restoreJob("completed", restore, minute(2)),
              compileJob("completed", compile, minute(2)),
            ]),
          ),
        ),
      ).toMatchObject({ kind: "fail" });
  });
});

// Replays scripted responses, repeating the last one.
const next = <T>(list: readonly T[] | undefined, index: number): T =>
  list![Math.min(index, list!.length - 1)]!;

function harness(
  responses: {
    readonly runAttempt?: number;
    readonly started?: readonly ApiResult<number>[];
    readonly artifacts: readonly ApiResult<readonly RunArtifact[]>[];
    readonly jobs?: readonly ApiResult<readonly ReleaseJob[]>[];
  },
  timeoutMs = 600_000,
) {
  let clock = 0;
  const calls = { started: 0, artifacts: 0, jobs: 0 };
  const sleeps: number[] = [];
  const log: string[] = [];
  const result = waitForRunArtifact({
    artifactName: "portable-build",
    runAttempt: responses.runAttempt ?? 1,
    producerJobs: [PRODUCER],
    attemptStartedAt: async () => next(responses.started, calls.started++),
    listArtifacts: async () => next(responses.artifacts, calls.artifacts++),
    listJobs: async () => next(responses.jobs ?? [ok([job("in_progress")])], calls.jobs++),
    timeoutMs,
    pollIntervalMs: 10_000,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    log: (message) => log.push(message),
  });
  return { result, log, calls, sleeps };
}

describe("waitForRunArtifact", () => {
  it("waits on a first attempt until the artifact appears", async () => {
    const run = harness({ artifacts: [ok([]), ok([]), ok([artifact(7, minute(3))])] });
    await expect(run.result).resolves.toBe(7);
    expect(run.calls).toEqual({ started: 0, artifacts: 3, jobs: 2 });
    expect(run.sleeps).toEqual([10_000, 10_000]);
    // One line per state change, not per poll.
    expect(run.log).toEqual([
      `[portable-build-wait] no artifact yet; "${PRODUCER}" is in_progress`,
      "[portable-build-wait] importing artifact 7 (uploaded by this attempt's producer)",
    ]);
  });

  it("imports at once on a first attempt that already has the artifact", async () => {
    const run = harness({ artifacts: [ok([artifact(7, minute(3))])] });
    await expect(run.result).resolves.toBe(7);
    expect(run.calls).toEqual({ started: 0, artifacts: 1, jobs: 0 });
  });

  it("fails fast when the producer fails", async () => {
    const run = harness({
      artifacts: [ok([])],
      jobs: [ok([job("in_progress")]), ok([job("completed", "failure", minute(3))])],
    });
    await expect(run.result).rejects.toThrow("completed with failure");
    expect(run.calls.artifacts).toBe(2);
  });

  it("reads the attempt's start once on a rerun", async () => {
    const run = harness({
      runAttempt: 2,
      started: [unavailable("HTTP 502"), ok(ATTEMPT_2)],
      artifacts: [
        ok([artifact(7, minute(3))]),
        ok([artifact(7, minute(3)), artifact(12, minute(63))]),
      ],
      jobs: [ok([job("in_progress")])],
    });
    await expect(run.result).resolves.toBe(12);
    expect(run.calls).toEqual({ started: 2, artifacts: 2, jobs: 1 });
  });

  it("retries failed artifact listings with backoff and never treats them as an artifact", async () => {
    const run = harness({
      artifacts: [
        unavailable("HTTP 502"),
        unavailable("request failed: Error: socket hang up"),
        unavailable("HTTP 403"),
        unavailable("HTTP 503"),
        unavailable("HTTP 503"),
        ok([artifact(7, minute(3))]),
      ],
    });
    await expect(run.result).resolves.toBe(7);
    expect(run.sleeps).toEqual([10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  it("fails at the deadline when listings stay unavailable", async () => {
    const run = harness({ artifacts: [unavailable("HTTP 502")] }, 120_000);
    await expect(run.result).rejects.toThrow("not available within 2 minutes");
  });

  it("fails at the deadline when the producer never finishes", async () => {
    const run = harness({ artifacts: [ok([])] }, 60_000);
    await expect(run.result).rejects.toThrow("not available within 1 minutes");
  });

  it("stops early on repeated permanent errors from a required endpoint", async () => {
    const run = harness({ artifacts: [unavailable("HTTP 401", true)] });
    await expect(run.result).rejects.toThrow("Cannot read this run's artifacts: HTTP 401");
    expect(run.calls.artifacts).toBe(3);
    const rerunJobs = harness({
      runAttempt: 2,
      started: [ok(ATTEMPT_2)],
      artifacts: [ok([artifact(7, minute(3))])],
      jobs: [unavailable("HTTP 404", true)],
    });
    await expect(rerunJobs.result).rejects.toThrow("Cannot read this attempt's jobs: HTTP 404");
  });

  it("fails fast with the artifact's name when the icon compile fails", async () => {
    let clock = 0;
    const log: string[] = [];
    const result = waitForRunArtifact({
      artifactName: "mac-icon-catalog",
      runAttempt: 1,
      producerJobs: [RESTORE, COMPILE],
      attemptStartedAt: async () => ok(0),
      listArtifacts: async () => ok([]),
      listJobs: async () =>
        clock === 0
          ? ok([restoreJob("completed", "success", minute(2)), compileJob("in_progress")])
          : ok([
              restoreJob("completed", "success", minute(2)),
              compileJob("completed", "failure", minute(3)),
            ]),
      timeoutMs: 600_000,
      pollIntervalMs: 10_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      log: (message) => log.push(message),
    });
    await expect(result).rejects.toThrow(`"${COMPILE}" completed with failure`);
    expect(log).toEqual([
      `[mac-icon-catalog-wait] no artifact yet; "${RESTORE}" is success; "${COMPILE}" is in_progress`,
    ]);
  });

  it("keeps waiting on a first attempt whose job list is unreadable", async () => {
    const run = harness({
      artifacts: [ok([]), ok([]), ok([]), ok([]), ok([artifact(7, minute(3))])],
      jobs: [unavailable("HTTP 404", true)],
    });
    await expect(run.result).resolves.toBe(7);
  });
});

const respond = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const apiArtifact = (id: number, created_at: string, expired = false) => ({
  id,
  name: "portable-build",
  expired,
  created_at,
});

describe("githubRunArtifactApi", () => {
  const config = {
    apiUrl: "https://api.example.test",
    repository: "owner/repo",
    runId: "42",
    runAttempt: "3",
    artifactName: "portable-build",
    token: "token",
  };

  it("reads every page of this run's portable-build artifacts", async () => {
    const urls: string[] = [];
    const pages = [
      {
        total_count: 2,
        artifacts: [apiArtifact(7, "2026-12-10T10:00:00Z", true)],
      },
      { total_count: 2, artifacts: [apiArtifact(12, "2026-12-10T11:00:00Z")] },
    ];
    const api = githubRunArtifactApi({
      ...config,
      fetch: async (url, init) => {
        urls.push(url);
        expect(init.headers.authorization).toBe("Bearer token");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        return respond(200, pages[urls.length - 1]);
      },
    });
    expect(await api.listArtifacts()).toEqual(
      ok([
        artifact(7, Date.parse("2026-12-10T10:00:00Z"), true),
        artifact(12, Date.parse("2026-12-10T11:00:00Z")),
      ]),
    );
    expect(urls).toEqual([
      "https://api.example.test/repos/owner/repo/actions/runs/42/artifacts?name=portable-build&per_page=100&page=1",
      "https://api.example.test/repos/owner/repo/actions/runs/42/artifacts?name=portable-build&per_page=100&page=2",
    ]);
  });

  it("lists only artifacts with the requested name", async () => {
    const urls: string[] = [];
    const api = githubRunArtifactApi({
      ...config,
      artifactName: "mac-icon-catalog",
      fetch: async (url) => {
        urls.push(url);
        return respond(200, { total_count: 0, artifacts: [] });
      },
    });
    expect(await api.listArtifacts()).toEqual(ok([]));
    expect(urls).toEqual([
      "https://api.example.test/repos/owner/repo/actions/runs/42/artifacts?name=mac-icon-catalog&per_page=100&page=1",
    ]);
  });

  it("reads this attempt's jobs and start", async () => {
    const urls: string[] = [];
    const api = githubRunArtifactApi({
      ...config,
      fetch: async (url) => {
        urls.push(url);
        return url.endsWith("/attempts/3")
          ? respond(200, { run_attempt: 3, run_started_at: "2026-12-10T11:00:00Z" })
          : respond(200, {
              total_count: 1,
              jobs: [
                {
                  name: PRODUCER,
                  status: "completed",
                  conclusion: "success",
                  completed_at: "2026-12-10T10:05:00Z",
                },
              ],
            });
      },
    });
    expect(await api.attemptStartedAt()).toEqual(ok(Date.parse("2026-12-10T11:00:00Z")));
    expect(await api.listJobs()).toEqual(
      ok([job("completed", "success", Date.parse("2026-12-10T10:05:00Z"))]),
    );
    expect(urls).toEqual([
      "https://api.example.test/repos/owner/repo/actions/runs/42/attempts/3",
      "https://api.example.test/repos/owner/repo/actions/runs/42/attempts/3/jobs?per_page=100&page=1",
    ]);
  });

  it.each([
    [401, true],
    [404, true],
    [403, false],
    [429, false],
    [502, false],
  ])("reports HTTP %i as unavailable (permanent: %s)", async (status, permanent) => {
    const api = githubRunArtifactApi({ ...config, fetch: async () => respond(status, {}) });
    expect(await api.listArtifacts()).toEqual(unavailable(`HTTP ${status}`, permanent));
  });

  it.each([
    ["not json", "malformed response"],
    [{ artifacts: [] }, "malformed response"],
    [{ total_count: 1, artifacts: "none" }, "malformed response"],
    [
      { total_count: 1, artifacts: [{ id: 7, name: "portable-build" }] },
      "malformed artifacts entry",
    ],
    [
      { total_count: 1, artifacts: [apiArtifact(0, "2026-12-10T10:00:00Z")] },
      "malformed artifacts entry",
    ],
    [{ total_count: 1, artifacts: [apiArtifact(7, "yesterday")] }, "malformed artifacts entry"],
  ])("never returns a partial or malformed listing (%#)", async (body, reason) => {
    const api = githubRunArtifactApi({ ...config, fetch: async () => respond(200, body) });
    expect(await api.listArtifacts()).toEqual(unavailable(reason));
  });

  it("rejects an attempt response for another attempt", async () => {
    const api = githubRunArtifactApi({
      ...config,
      fetch: async () => respond(200, { run_attempt: 2, run_started_at: "2026-12-10T11:00:00Z" }),
    });
    expect(await api.attemptStartedAt()).toEqual(unavailable("malformed response"));
  });

  it("reports a thrown or timed-out request as transient", async () => {
    const api = githubRunArtifactApi({
      ...config,
      fetch: async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    });
    expect(await api.listJobs()).toMatchObject({ kind: "unavailable", permanent: false });
  });
});
