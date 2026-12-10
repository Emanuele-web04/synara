// FILE: wait-for-portable-build.ts
// Purpose: Blocks a packaging job until this run attempt's portable-build
//          artifact is resolved, then writes its ID as the step output
//          `artifact_id`. Uses only Node built-ins, so it can run before or
//          after dependency installation.
// Usage: node scripts/wait-for-portable-build.ts --producer-job "<build_portable job name>" [--timeout-minutes 25]
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { githubPortableBuildApi, waitForPortableBuild } from "./lib/portable-build-wait.ts";
import { serializeReleaseGithubOutput } from "./lib/release-github-output.ts";

const { values } = parseArgs({
  options: {
    "producer-job": { type: "string" },
    "timeout-minutes": { type: "string", default: "25" },
  },
});
const producerJob = values["producer-job"]?.trim();
if (!producerJob) throw new Error("--producer-job is required.");
const timeoutMinutes = Number(values["timeout-minutes"]);
if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0)
  throw new Error(`Invalid --timeout-minutes: ${values["timeout-minutes"]}`);

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const runAttempt = required("GITHUB_RUN_ATTEMPT");
if (!/^[1-9][0-9]*$/.test(runAttempt)) throw new Error(`Invalid GITHUB_RUN_ATTEMPT: ${runAttempt}`);
const githubOutput = required("GITHUB_OUTPUT");
const api = githubPortableBuildApi({
  apiUrl: process.env.GITHUB_API_URL?.trim() || "https://api.github.com",
  repository: required("GITHUB_REPOSITORY"),
  runId: required("GITHUB_RUN_ID"),
  runAttempt,
  token: required("GH_TOKEN"),
  fetch: (url, init) => fetch(url, init),
});

const artifactId = await waitForPortableBuild({
  runAttempt: Number(runAttempt),
  producerJob,
  ...api,
  timeoutMs: timeoutMinutes * 60_000,
  pollIntervalMs: 10_000,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: console.log,
});
appendFileSync(githubOutput, serializeReleaseGithubOutput({ artifact_id: String(artifactId) }));
