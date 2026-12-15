import { Effect, Path } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { writeFileStringAtomically } from "./atomicWrite";

export const BETA_USAGE_SNAPSHOT_FILE_NAME = "usage-snapshot.json";
export const BETA_USAGE_SNAPSHOT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BETA_USAGE_SNAPSHOT_WINDOW_MS = 24 * 60 * 60 * 1000;

interface CountRow {
  readonly n: number;
}

export const writeBetaUsageSnapshot = (homeDir: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const path = yield* Path.Path;
    const since = new Date(Date.now() - BETA_USAGE_SNAPSHOT_WINDOW_MS).toISOString();

    const projects = yield* sql<CountRow>`
      SELECT COUNT(*) AS n FROM projection_projects WHERE deleted_at IS NULL
    `;
    const activeThreads = yield* sql<CountRow>`
      SELECT COUNT(DISTINCT thread_id) AS n FROM projection_turns WHERE requested_at >= ${since}
    `;
    const snapshot = {
      v: 1,
      generatedAt: new Date().toISOString(),
      projects: Number(projects[0]?.n ?? 0),
      activeThreads: Number(activeThreads[0]?.n ?? 0),
    };
    yield* writeFileStringAtomically({
      filePath: path.join(homeDir, "diagnostics", BETA_USAGE_SNAPSHOT_FILE_NAME),
      contents: `${JSON.stringify(snapshot)}\n`,
    });
  });

export const startBetaUsageSnapshotJob = (homeDir: string) =>
  Effect.gen(function* () {
    while (true) {
      yield* writeBetaUsageSnapshot(homeDir).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("remote usage snapshot write failed").pipe(
            Effect.annotateLogs({ cause: String(cause) }),
          ),
        ),
      );
      yield* Effect.sleep(BETA_USAGE_SNAPSHOT_INTERVAL_MS);
    }
  }).pipe(Effect.forkScoped);
