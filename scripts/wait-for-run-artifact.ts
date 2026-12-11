// FILE: wait-for-run-artifact.ts
// Purpose: Blocks a packaging job until this run attempt's artifact with the
//          given name is resolved, then writes its ID as the step output
//          `artifact_id`. Uses only Node built-ins, so it can run before or
//          after dependency installation.
// Usage: node scripts/wait-for-run-artifact.ts --artifact <name>
//          --producer-job "<job name>" [--producer-job "<job name>" ...] [--timeout-minutes 25]
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { githubRunArtifactApi, waitForRunArtifact } from "./lib/run-artifact-wait.ts";
import { serializeReleaseGithubOutput } from "./lib/release-github-output.ts";

const { values } = parseArgs({
  options: {
    artifact: { type: "string" },
    "producer-job": { type: "string", multiple: true },
    "timeout-minutes": { type: "string", default: "25" },
  },
});
const artifactName = values.artifact?.trim();
if (!artifactName) throw new Error("--artifact is required.");
const producerJobs = (values["producer-job"] ?? []).map((name) => name.trim());
if (producerJobs.length === 0 || producerJobs.some((name) => !name))
  throw new Error("--producer-job is required and must not be empty.");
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
const api = githubRunArtifactApi({
  apiUrl: process.env.GITHUB_API_URL?.trim() || "https://api.github.com",
  repository: required("GITHUB_REPOSITORY"),
  runId: required("GITHUB_RUN_ID"),
  runAttempt,
  artifactName,
  token: required("GH_TOKEN"),
  fetch: (url, init) => fetch(url, init),
});

const artifactId = await waitForRunArtifact({
  artifactName,
  runAttempt: Number(runAttempt),
  producerJobs,
  ...api,
  timeoutMs: timeoutMinutes * 60_000,
  pollIntervalMs: 10_000,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: console.log,
});
// GitHub's artifact listing is eventually consistent: a download issued in the
// second after the first sighting once listed the run without this artifact and
// failed its leg. The ID is handed on only once a later listing still shows it.
for (let attempt = 1; ; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const listed = await api.listArtifacts();
  if (listed.kind === "ok" && listed.value.some((artifact) => artifact.id === artifactId)) break;
  if (attempt === 20)
    throw new Error(`${artifactName} artifact ${artifactId} was listed once and not again.`);
  console.log(`[${artifactName}-wait] artifact ${artifactId} is not listed consistently yet`);
}
appendFileSync(githubOutput, serializeReleaseGithubOutput({ artifact_id: String(artifactId) }));
