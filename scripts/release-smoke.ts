// FILE: release-smoke.ts
// Purpose: Smoke-tests release version alignment and merged macOS updater manifests.
// Layer: Release verification script
// Depends on: update-release-package-versions.ts and merge-mac-update-manifests.ts.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SYNARA_DESKTOP_UPDATE_CHANNEL,
  SYNARA_PRODUCTION_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";

import {
  readReleaseUpdatePolicyConfig,
  resolveReleaseUpdatePolicy,
  RETIRED_BETA_RELEASE_ERROR,
} from "./lib/release-update-policy.ts";
import {
  RELEASE_LOCKFILE_PATH,
  RELEASE_PATCHES_PATH,
  RELEASE_WORKSPACE_MANIFEST_PATHS,
} from "./lib/release-workspace-manifests.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function copyWorkspaceManifestFixture(targetRoot: string): void {
  for (const relativePath of RELEASE_WORKSPACE_MANIFEST_PATHS) {
    const sourcePath = resolve(repoRoot, relativePath);
    const destinationPath = resolve(targetRoot, relativePath);
    mkdirSync(dirname(destinationPath), { recursive: true });
    cpSync(sourcePath, destinationPath);
  }
  cpSync(resolve(repoRoot, RELEASE_LOCKFILE_PATH), resolve(targetRoot, RELEASE_LOCKFILE_PATH));
  cpSync(resolve(repoRoot, RELEASE_PATCHES_PATH), resolve(targetRoot, RELEASE_PATCHES_PATH), {
    recursive: true,
  });
}

function writeMacManifestFixtures(targetRoot: string): { arm64Path: string; x64Path: string } {
  const assetDirectory = resolve(targetRoot, "release-assets");
  mkdirSync(assetDirectory, { recursive: true });

  const arm64Path = resolve(assetDirectory, "latest-mac.yml");
  const x64Path = resolve(assetDirectory, "latest-mac-x64.yml");

  writeFileSync(
    arm64Path,
    `version: 9.9.9-smoke.0
files:
  - url: Synara-9.9.9-smoke.0-arm64.zip
    sha512: arm64zip
    size: 125621344
path: Synara-9.9.9-smoke.0-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-08T10:32:14.587Z'
`,
  );

  writeFileSync(
    x64Path,
    `version: 9.9.9-smoke.0
files:
  - url: Synara-9.9.9-smoke.0-x64.zip
    sha512: x64zip
    size: 132000112
path: Synara-9.9.9-smoke.0-x64.zip
sha512: x64zip
releaseDate: '2026-03-08T10:36:07.540Z'
`,
  );

  return { arm64Path, x64Path };
}

function assertContains(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(message);
  }
}

function assertNotContains(haystack: string, needle: string, message: string): void {
  if (haystack.includes(needle)) {
    throw new Error(message);
  }
}

function verifyCanonicalIdentity(): void {
  const serverPackage = JSON.parse(
    readFileSync(resolve(repoRoot, "apps/server/package.json"), "utf8"),
  ) as { name?: string; bin?: Record<string, string> };
  if (serverPackage.name !== "@synara/cli") {
    throw new Error(`Expected CLI package @synara/cli, got ${serverPackage.name ?? "<missing>"}.`);
  }
  const expectedBinaries = {
    synara: "dist/index.mjs",
    "synara-compact-database": "dist/compactDatabase.mjs",
    "synara-restore-migration-backup": "dist/restoreMigrationBackup.mjs",
  };
  if (JSON.stringify(serverPackage.bin ?? {}) !== JSON.stringify(expectedBinaries)) {
    throw new Error(
      "Expected the CLI to expose only the Synara entry point and database maintenance binaries.",
    );
  }
  if (SYNARA_PRODUCTION_BUNDLE_ID !== "com.emanueledipietro.synara") {
    throw new Error(`Unexpected production bundle ID: ${SYNARA_PRODUCTION_BUNDLE_ID}.`);
  }
  if (SYNARA_DESKTOP_UPDATE_CHANNEL !== "synara") {
    throw new Error(`Unexpected desktop update channel: ${SYNARA_DESKTOP_UPDATE_CHANNEL}.`);
  }

  const releasePolicy = readReleaseUpdatePolicyConfig(repoRoot);
  const resolvedPolicy = resolveReleaseUpdatePolicy("9.9.9", releasePolicy);
  if (
    resolvedPolicy.lane !== "clean" ||
    !resolvedPolicy.makeLatest ||
    resolvedPolicy.mirrorToStableChannel
  ) {
    throw new Error("Expected stable clean Synara releases to publish on GitHub Latest.");
  }
  let retiredBetaError: unknown;
  try {
    resolveReleaseUpdatePolicy("9.9.10-beta.1", releasePolicy);
  } catch (error) {
    retiredBetaError = error;
  }
  if (
    !(retiredBetaError instanceof Error) ||
    retiredBetaError.message !== RETIRED_BETA_RELEASE_ERROR
  ) {
    throw new Error("Expected release preflight to refuse retired Beta release tags.");
  }
}

async function verifyReleaseWorkflowSafety(): Promise<void> {
  // Bun is the pinned release toolchain and already required by this smoke.
  const parseYaml = (source: string): unknown =>
    JSON.parse(
      execFileSync(
        "bun",
        ["-e", "process.stdout.write(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))"],
        { input: source, encoding: "utf8" },
      ),
    );
  const workflow = readFileSync(
    resolve(repoRoot, ".github/workflows/release.yml"),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const platformWorkflow = readFileSync(
    resolve(repoRoot, ".github/workflows/release-platform.yml"),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const packagingJob = platformWorkflow.slice(platformWorkflow.indexOf("\njobs:\n"));
  assertContains(
    workflow,
    "\npermissions: {}\n",
    "Expected the release workflow to deny GITHUB_TOKEN permissions by default.",
  );
  assertNotContains(
    workflow,
    "permissions:\n  contents: write\n  id-token: write",
    "Release-wide publication permissions must not be inherited by every job.",
  );
  assertContains(
    workflow,
    "  preflight:\n    name: Preflight\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n    permissions:\n      contents: read",
    "Expected preflight to receive read-only repository access.",
  );
  const macBuildJob = workflow.slice(
    workflow.indexOf("  build_mac:\n"),
    workflow.indexOf("  build:\n"),
  );
  const buildJob = workflow.slice(
    workflow.indexOf("  build:\n"),
    workflow.indexOf("  publish_cli:\n"),
  );
  const buildSteps = packagingJob.split(/\n      - /).slice(1);
  const defenderIndex = buildSteps.findIndex((step) =>
    step.includes("run: ./scripts/verify-windows-defender.ps1"),
  );
  const startupIndex = buildSteps.findIndex((step) =>
    step.includes("node scripts/verify-packaged-desktop-startup.ts"),
  );
  const uploadIndex = buildSteps.findIndex((step) =>
    step.includes("name: desktop-${{ inputs.platform }}-${{ inputs.arch }}"),
  );
  if (defenderIndex < 0 || startupIndex <= defenderIndex || uploadIndex <= defenderIndex) {
    throw new Error("Windows Defender must qualify installers before startup or artifact upload.");
  }
  const defenderStep = buildSteps[defenderIndex]!;
  if (/continue-on-error:\s*(?!false(?:\s|$))\S/.test(defenderStep)) {
    throw new Error("Windows Defender qualification must not be optional.");
  }
  const defenderPredicate = defenderStep.match(/\n        if: (.+)/)?.[1];
  if (!defenderPredicate) throw new Error("Missing Windows Defender platform predicate.");
  const scans = new Function("inputs", `return ${defenderPredicate};`) as (inputs: {
    platform: string;
  }) => boolean;
  for (const platform of ["win", "mac", "linux"]) {
    if (scans({ platform }) !== (platform === "win")) {
      throw new Error(`Incorrect Defender routing for ${platform}.`);
    }
  }
  const defenderId = defenderStep.match(/\n        id: (.+)/)?.[1];
  const evidenceStep = buildSteps.find((step) =>
    step.includes("name: windows-defender-${{ inputs.arch }}"),
  );
  const evidencePredicate = evidenceStep?.match(/\n        if: \$\{\{ (.+) \}\}/)?.[1];
  if (!defenderId || !evidencePredicate) throw new Error("Missing Defender evidence routing.");
  const preservesEvidence = new Function(
    "inputs",
    "steps",
    "always",
    `return ${evidencePredicate};`,
  ) as (
    inputs: { platform: string },
    steps: Record<string, { outcome: string }>,
    always: () => boolean,
  ) => boolean;
  for (const outcome of ["success", "failure", "cancelled", "skipped"]) {
    const upload = preservesEvidence(
      { platform: "win" },
      { [defenderId]: { outcome } },
      () => true,
    );
    if (upload !== (outcome !== "skipped")) {
      throw new Error(`Incorrect Defender evidence upload after ${outcome} scan.`);
    }
  }
  for (const job of [macBuildJob, buildJob])
    assertContains(
      job,
      "uses: ./.github/workflows/release-platform.yml",
      "Missing native workflow.",
    );
  type Step = {
    name?: string;
    id?: string;
    uses?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
    shell?: string;
    background?: boolean;
    wait?: string | string[];
    "timeout-minutes"?: number;
    "continue-on-error"?: boolean | string;
  };
  const platformDefinition = parseYaml(platformWorkflow) as {
    jobs: Record<string, { if?: string; "timeout-minutes"?: number; steps: Step[] }>;
  };
  // Every leg packages on a runner of its own architecture (release-build-scope.ts),
  // so the packaging job launches the app it built. A second job would add a runner
  // allocation and an artifact transfer to the release's longest leg.
  if (Object.keys(platformDefinition.jobs).length !== 1) {
    throw new Error("Successful packaging and qualification must share one runner.");
  }
  const packagingSteps = Object.values(platformDefinition.jobs)[0]!.steps;
  const startupStepIndex = packagingSteps.findIndex((step) =>
    step.run?.includes("node scripts/verify-packaged-desktop-startup.ts"),
  );
  const artifactUploadIndex = packagingSteps.findIndex(
    (step) => step.with?.name === "desktop-${{ inputs.platform }}-${{ inputs.arch }}",
  );
  const startupStep = packagingSteps[startupStepIndex];
  if (
    !startupStep ||
    artifactUploadIndex <= startupStepIndex ||
    startupStep.if !== undefined ||
    startupStep["continue-on-error"] !== undefined
  ) {
    throw new Error("Every platform must pass its startup smoke before its artifact is uploaded.");
  }
  // The publisher takes each leg's artifact, which exists only after that smoke.
  const releaseSteps = (parseYaml(workflow) as { jobs: Record<string, { steps: Step[] }> }).jobs
    .release!.steps;
  const desktopDownloadIndex = releaseSteps.findIndex(
    (step) => step.name === "Download qualified desktop artifacts",
  );
  const desktopDownload = releaseSteps[desktopDownloadIndex];
  if (
    !desktopDownload?.uses?.startsWith("actions/download-artifact@") ||
    desktopDownloadIndex >=
      releaseSteps.findIndex((step) => step.name === "Merge macOS updater manifests") ||
    desktopDownload.with?.pattern !== "desktop-*" ||
    desktopDownload.with?.path !== "release-assets" ||
    desktopDownload.if !== undefined ||
    desktopDownload["continue-on-error"] !== undefined ||
    releaseSteps.some((step) => step.with?.["artifact-ids"] !== undefined)
  ) {
    throw new Error(
      "Publication must consume the artifact each packaging leg smoked and uploaded.",
    );
  }
  const nativeSteps = Object.values(platformDefinition.jobs)[0]!.steps;
  const stepById = (id: string): Step => {
    const step = nativeSteps.find((step) => step.id === id);
    if (!step) throw new Error(`Missing native release step ${id}.`);
    return step;
  };
  // Resumed packaging and the startup smoke import shared runtime code.
  // Frozen, script-free dependencies must be present before either source verifier.
  for (const [jobName, job] of Object.entries(platformDefinition.jobs)) {
    const verificationIndex = job.steps.findIndex((step) =>
      /node scripts\/verify-(?:release-artifact-checkpoint|packaged-desktop-startup)\.ts/.test(
        step.run ?? "",
      ),
    );
    if (verificationIndex < 0) continue;
    const preparation = job.steps.slice(0, verificationIndex);
    const bunIndex = preparation.findIndex((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
    const installIndex = preparation.findIndex((step) => {
      const command =
        step.run
          ?.replace(/\\\r?\n/g, " ")
          .trim()
          .split(/\s+/) ?? [];
      return command[0] === "bun" && command[1] === "install";
    });
    const install = preparation[installIndex];
    const args =
      install?.run
        ?.replace(/\\\r?\n/g, " ")
        .trim()
        .split(/\s+/) ?? [];
    if (
      bunIndex < 0 ||
      installIndex <= bunIndex ||
      preparation[bunIndex]?.if ||
      install?.if ||
      preparation[bunIndex]?.with?.["bun-version-file"] !== "package.json" ||
      !args.includes("--frozen-lockfile") ||
      !args.includes("--ignore-scripts")
    ) {
      throw new Error(
        `${jobName} source verification requires unconditional pinned Bun and frozen, script-free dependencies.`,
      );
    }
    // The startup smoke imports the server's supervised process teardown, so a
    // filtered install must keep the server workspace beside @synara/scripts.
    if (
      args.includes("--filter") &&
      !args.includes("'!@synara/marketing'") &&
      !(args.includes("'@synara/scripts'") && args.includes("'@synara/cli'"))
    ) {
      throw new Error(
        `${jobName} must install the scripts and server workspaces it verifies with.`,
      );
    }
  }
  const evaluates = (step: Step, context: Record<string, unknown>): boolean => {
    if (!step.if) throw new Error(`Missing conditional admission for ${step.name}.`);
    const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    return Boolean(
      new Function(...Object.keys(context), `return ${expression};`)(...Object.values(context)),
    );
  };
  const lookup = stepById("checkpoint_lookup");
  if (
    evaluates(lookup, { github: { run_attempt: 1 } }) ||
    !evaluates(lookup, { github: { run_attempt: 2 } })
  ) {
    throw new Error("Checkpoint lookup must run only on retries.");
  }
  const restore = nativeSteps.find(
    (step) => step.with?.["artifact-ids"] === "${{ steps.checkpoint_lookup.outputs.artifact_id }}",
  );
  if (
    !restore ||
    restore.with?.["run-id"] !== "${{ github.run_id }}" ||
    restore.with?.repository !== "${{ github.repository }}"
  ) {
    throw new Error("Checkpoint download must be bound to the current run and repository.");
  }
  for (const artifactId of ["", "42"]) {
    const context = { steps: { checkpoint_lookup: { outputs: { artifact_id: artifactId } } } };
    for (const step of [restore, stepById("restore_checkpoint")]) {
      if (evaluates(step, context) !== Boolean(artifactId))
        throw new Error("Checkpoint restore/verification admission mismatch.");
    }
  }
  const verifyIndex = nativeSteps.indexOf(stepById("restore_checkpoint"));
  const buildIndex = nativeSteps.indexOf(stepById("build_artifact"));
  const provenanceIndex = nativeSteps.indexOf(stepById("provenance"));
  if (
    verifyIndex <= nativeSteps.indexOf(restore) ||
    buildIndex <= verifyIndex ||
    provenanceIndex <= buildIndex ||
    defenderIndex <= provenanceIndex ||
    uploadIndex <= startupIndex
  ) {
    throw new Error("Restore, build, provenance and qualification order is unsafe.");
  }
  // Execute real workflow conditions for every preparation step. A valid
  // restored checkpoint skips the entire build; a cache miss keeps the full path.
  for (const platform of ["mac", "win", "linux"]) {
    for (const step of nativeSteps.slice(verifyIndex + 1, provenanceIndex + 1)) {
      // A wait step takes no condition; it joins background steps that must
      // carry the checkpoint guard themselves.
      if (step.wait !== undefined) {
        const joined = [step.wait].flat().map((id) => stepById(id));
        if (step.if !== undefined || joined.some((background) => background.background !== true))
          throw new Error(`${step.name} must join background steps without its own condition.`);
        continue;
      }
      const withOutcome = (outcome: string, sshRuntime = false) =>
        evaluates(step, {
          inputs: { platform, build_ssh_runtime: sshRuntime },
          steps: { restore_checkpoint: { outcome } },
        });
      if (withOutcome("success"))
        throw new Error(`Restored ${platform} checkpoint repeats ${step.name}.`);
      // A restored checkpoint skips packaging but still builds the macOS SSH
      // runtime, so only that runtime and the portable import it reads run.
      const sshInput =
        step.id === "portable_build" ||
        step.uses === "./.github/actions/restore-portable-build" ||
        step.id === "ssh_runtime";
      if (
        withOutcome("success", true) !==
        (sshInput && (platform === "mac" || step.id !== "ssh_runtime"))
      )
        throw new Error(`Restored ${platform} checkpoint with an SSH runtime runs ${step.name}.`);
      if (step.id === "build_artifact" && !withOutcome("skipped"))
        throw new Error("Checkpoint miss must build.");
    }
  }
  const backupVerify = stepById("checkpoint_backup_verify");
  for (const step of nativeSteps.slice(0, nativeSteps.indexOf(backupVerify))) {
    if (step["continue-on-error"] !== undefined && step["continue-on-error"] !== false) {
      throw new Error(`Release failures must not be ignored by ${step.name}.`);
    }
    const diagnosticEvidence = step.with?.name === "windows-defender-${{ inputs.arch }}";
    if (!diagnosticEvidence && /\b(?:always|cancelled|failure|success)\s*\(/.test(step.if ?? "")) {
      throw new Error(`Normal release step ${step.name} must retain implicit success admission.`);
    }
  }
  for (const step of [backupVerify, stepById("restore_checkpoint")]) {
    if (!step.run?.includes("node scripts/verify-release-artifact-checkpoint.ts"))
      throw new Error("Checkpoint transfer requires the full identity and byte verifier.");
  }
  const backupUpload = nativeSteps.find((step) =>
    step.with?.name?.startsWith("candidate-desktop-"),
  );
  if (!backupUpload) throw new Error("Missing failed-attempt checkpoint persistence.");
  for (const failed of [false, true])
    for (const cancelled of [false, true]) {
      for (const provenance of ["success", "failure", "skipped"])
        for (const restored of ["success", "skipped"]) {
          const context = {
            failure: () => failed,
            cancelled: () => cancelled,
            steps: {
              provenance: { outcome: provenance },
              restore_checkpoint: { outcome: restored },
            },
          };
          if (
            evaluates(backupVerify, context) !==
            (failed && !cancelled && provenance === "success" && restored !== "success")
          ) {
            throw new Error(
              "Checkpoint backup must be limited to verified, freshly built failure payloads.",
            );
          }
        }
      for (const verified of ["success", "failure", "skipped"]) {
        if (
          evaluates(backupUpload, {
            failure: () => failed,
            cancelled: () => cancelled,
            steps: { checkpoint_backup_verify: { outcome: verified } },
          }) !== (failed && !cancelled && verified === "success")
        ) {
          throw new Error(
            "Checkpoint upload must not run on success, cancellation or changed bytes.",
          );
        }
      }
    }
  // Run the actual GitHub lookup script against an API boundary fixture; the
  // response includes unrelated and expired artifacts to catch a broad lookup.
  const lookupScript = lookup.with?.script;
  if (!lookupScript) throw new Error("Missing same-run checkpoint lookup.");
  const executeLookup = new Function(
    "github",
    "context",
    "process",
    "core",
    `return (async () => { ${lookupScript} })();`,
  );
  for (const scenario of ["hit", "duplicate", "miss", "api-error"]) {
    const outputs: Record<string, unknown> = {};
    let listedCurrentRun = false;
    let errorMessage = "";
    const endpoint = {};
    try {
      await executeLookup(
        {
          rest: { actions: { listWorkflowRunArtifacts: endpoint } },
          paginate: async (method: unknown, options: Record<string, unknown>) => {
            if (
              method !== endpoint ||
              options.run_id !== 123 ||
              options.owner !== "owner" ||
              options.repo !== "repo"
            )
              throw new Error("Checkpoint lookup escaped current run.");
            listedCurrentRun = true;
            if (scenario === "api-error") throw new Error("expected API failure");
            return [
              { id: 11, name: "other", expired: false },
              { id: 12, name: "candidate-desktop-mac-x64", expired: true },
              ...(scenario !== "miss"
                ? [{ id: 13, name: "candidate-desktop-mac-x64", expired: false }]
                : []),
              ...(scenario === "duplicate"
                ? [{ id: 14, name: "candidate-desktop-mac-x64", expired: false }]
                : []),
            ];
          },
        },
        { repo: { owner: "owner", repo: "repo" }, runId: 123 },
        { env: { CHECKPOINT_NAME: "candidate-desktop-mac-x64" } },
        {
          setOutput: (key: string, value: unknown) => {
            outputs[key] = value;
          },
        },
      );
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    const expectedError =
      scenario === "api-error"
        ? "expected API failure"
        : scenario === "duplicate"
          ? "More than one checkpoint matches this platform in this run."
          : "";
    if (
      !listedCurrentRun ||
      errorMessage !== expectedError ||
      (!expectedError && outputs.artifact_id !== (scenario === "miss" ? "" : 13))
    ) {
      throw new Error(`Incorrect checkpoint lookup result for ${scenario}.`);
    }
  }
  assertContains(
    platformWorkflow,
    "permissions:\n  contents: read\n  actions: read",
    "Native jobs require only repository and artifact reads.",
  );
  // Execute the actual job predicate against failed/skipped prerequisites. A
  // matching source string would not detect a permissive OR elsewhere in it.
  const predicate = macBuildJob.match(/    if: \$\{\{ (.+) \}\}/)?.[1];
  if (!predicate) throw new Error("Missing packaging admission predicate.");
  const admits = new Function("needs", "cancelled", `return ${predicate};`) as (
    needs: Record<string, unknown>,
    cancelled: () => boolean,
  ) => boolean;
  const prerequisites = ["preflight"];
  const dependencies = macBuildJob.match(/    needs: \[(.+)\]/)?.[1]?.split(/,\s*/) ?? [];
  if (dependencies.length !== 1 || dependencies[0] !== "preflight")
    throw new Error("macOS packaging must depend only on preflight.");
  // Packaging installs and provisions while the icon catalog and portable
  // JavaScript are produced, then waits in-job for both artifacts (checked
  // below); `needs` would idle that setup on a runner queue.
  for (const independentJob of [
    "quality",
    "web_tests",
    "server_tests",
    "prepare_cua",
    "build_portable",
    "restore_mac_icon",
    "build_mac_icon",
  ]) {
    if (dependencies.includes(independentJob))
      throw new Error(`Packaging unnecessarily waits for ${independentJob}.`);
    if (predicate.includes(independentJob))
      throw new Error(`macOS packaging admission must not read ${independentJob}.`);
  }
  const successful: Record<string, { result: string; outputs?: Record<string, string> }> = {
    preflight: { result: "success", outputs: { package_artifacts: "true", build_icon: "true" } },
  };
  if (!admits(successful, () => false)) throw new Error("Valid packaging is blocked.");
  if (admits(successful, () => true)) throw new Error("Cancelled release can package artifacts.");
  for (const name of prerequisites) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      if (admits({ ...successful, [name]: { ...successful[name], result } }, () => false))
        throw new Error(`Packaging admitted ${name}=${result}.`);
    }
  }
  if (
    admits(
      {
        ...successful,
        preflight: {
          result: "success",
          outputs: { package_artifacts: "false", build_icon: "true" },
        },
      },
      () => false,
    )
  )
    throw new Error("macOS packaging can start for a build-only stage without artifacts.");
  if (
    admits(
      {
        ...successful,
        preflight: {
          result: "success",
          outputs: { package_artifacts: "true", build_icon: "false" },
        },
      },
      () => false,
    )
  )
    throw new Error("macOS packaging can start for a scope without macOS.");
  const nonMacDependencies = buildJob.match(/    needs: \[(.+)\]/)?.[1]?.split(/,\s*/) ?? [];
  if (nonMacDependencies.length !== 1 || nonMacDependencies[0] !== "preflight")
    throw new Error("Non-macOS packaging must depend only on preflight.");
  const nonMacPredicate = buildJob.match(/    if: \$\{\{ (.+) \}\}/)?.[1];
  if (!nonMacPredicate) throw new Error("Missing non-macOS packaging admission predicate.");
  if (nonMacPredicate.includes("build_portable"))
    throw new Error("Non-macOS packaging admission must not read build_portable.");
  const admitsNonMac = new Function("needs", "cancelled", `return ${nonMacPredicate};`);
  const nonMacNeeds = {
    preflight: { result: "success", outputs: { package_non_mac: "true" } },
  };
  if (!admitsNonMac(nonMacNeeds, () => false))
    throw new Error("Non-macOS packaging waits for an unrelated job.");
  if (
    admitsNonMac(nonMacNeeds, () => true) ||
    admitsNonMac(
      { ...nonMacNeeds, preflight: { result: "success", outputs: { package_non_mac: "false" } } },
      () => false,
    )
  )
    throw new Error("Non-macOS packaging admitted an unselected or cancelled scope.");
  for (const job of nonMacDependencies) {
    for (const result of ["failure", "cancelled", "skipped", ""])
      if (admitsNonMac({ ...nonMacNeeds, [job]: { ...successful[job], result } }, () => false))
        throw new Error(`Non-macOS packaging admitted ${job}=${result}.`);
  }
  // Without `needs` on their producers, packaging must wait for this attempt's
  // portable-build and (macOS) mac-icon-catalog artifacts itself, keyed on the
  // artifact rather than a job name, and import exactly the ID each wait
  // resolved. The publishers below still await every producer directly.
  const producerJobs = (
    parseYaml(workflow) as {
      jobs: Record<string, { name?: string; if?: string; "timeout-minutes"?: number }>;
    }
  ).jobs;
  const checkpointGuard = "steps.restore_checkpoint.outcome != 'success'";
  const packagingMinutes = Object.values(platformDefinition.jobs)[0]!["timeout-minutes"];
  const verifyArtifactWait = (options: {
    readonly artifact: string;
    readonly id: string;
    readonly guard: string;
    readonly producers: readonly string[];
    readonly description: string;
  }) => {
    const waits = nativeSteps.filter((step) =>
      step.run?.includes(`scripts/wait-for-run-artifact.ts --artifact ${options.artifact} `),
    );
    const wait = waits[0];
    const producers = options.producers.map((job) => producerJobs[job]);
    const minutes = Number(wait?.run?.match(/ --timeout-minutes (\d+)$/)?.[1]);
    const producerArgs = producers.map((job) => ` --producer-job "${job?.name}"`).join("");
    if (
      waits.length !== 1 ||
      producers.some((job) => !job?.name) ||
      wait?.run !==
        `node scripts/wait-for-run-artifact.ts --artifact ${options.artifact}${producerArgs} --timeout-minutes ${minutes}` ||
      wait.id !== options.id ||
      wait.shell !== "bash" ||
      wait.env?.GH_TOKEN !== "${{ github.token }}" ||
      wait.if !== options.guard ||
      wait["continue-on-error"] !== undefined ||
      wait.background !== undefined ||
      !(verifyIndex < nativeSteps.indexOf(wait)) ||
      nativeSteps.some((step) => step.with?.name === options.artifact)
    )
      throw new Error(
        `Packaging must wait for this attempt's ${options.artifact} artifact (${options.description}).`,
      );
    // The deadline outlasts its producers one after the other; the step and the
    // job outlast the deadline.
    const producerMinutes = producers.map((job) => job!["timeout-minutes"]);
    const stepMinutes = wait["timeout-minutes"];
    if (
      producerMinutes.some((value) => typeof value !== "number") ||
      typeof stepMinutes !== "number" ||
      typeof packagingMinutes !== "number" ||
      !(minutes > producerMinutes.reduce<number>((sum, value) => sum + value!, 0)) ||
      !(stepMinutes > minutes) ||
      !(packagingMinutes > stepMinutes)
    )
      throw new Error(
        `The ${options.artifact} wait must be bounded above its producers' timeouts.`,
      );
    return nativeSteps.indexOf(wait);
  };
  const portableGuard = `${checkpointGuard} || inputs.build_ssh_runtime`;
  const waitIndex = verifyArtifactWait({
    artifact: "portable-build",
    id: "portable_build",
    guard: portableGuard,
    producers: ["build_portable"],
    description: "build_portable",
  });
  const portableRestores = nativeSteps.filter(
    (step) => step.uses === "./.github/actions/restore-portable-build",
  );
  const portableRestore = portableRestores[0];
  const portableRestoreIndex = portableRestore ? nativeSteps.indexOf(portableRestore) : -1;
  if (
    portableRestores.length !== 1 ||
    portableRestore?.if !== portableGuard ||
    portableRestore["continue-on-error"] !== undefined ||
    portableRestore.with?.["artifact-id"] !== "${{ steps.portable_build.outputs.artifact_id }}" ||
    waitIndex + 1 !== portableRestoreIndex ||
    !(portableRestoreIndex < buildIndex)
  ) {
    throw new Error(
      "Packaging must wait for this attempt's portable-build artifact and import the ID it resolved.",
    );
  }
  // The icon catalog has two producers: the Linux restore on an exact hit, the
  // xcode-27 compile after a miss. The wait fails fast when either ends without
  // success and the download imports the one ID it resolved, from this run.
  const macGuard = `inputs.platform == 'mac' && ${checkpointGuard}`;
  const iconWaitIndex = verifyArtifactWait({
    artifact: "mac-icon-catalog",
    id: "mac_icon",
    guard: macGuard,
    producers: ["restore_mac_icon", "build_mac_icon"],
    description: "restore_mac_icon or build_mac_icon",
  });
  const iconDownload = nativeSteps[iconWaitIndex + 1];
  const iconCatalogIndex = nativeSteps.findIndex((step) =>
    step.run?.includes(
      'echo "SYNARA_MAC_ICON_CATALOG=$RUNNER_TEMP/mac-icon/Assets.car" >> "$GITHUB_ENV"',
    ),
  );
  const iconCatalog = nativeSteps[iconCatalogIndex];
  if (
    iconDownload?.name !== "Download macOS icon catalog" ||
    !iconDownload.uses?.startsWith("actions/download-artifact@") ||
    iconDownload.if !== macGuard ||
    iconDownload["continue-on-error"] !== undefined ||
    iconDownload.with?.["artifact-ids"] !== "${{ steps.mac_icon.outputs.artifact_id }}" ||
    iconDownload.with?.name !== undefined ||
    iconDownload.with?.["run-id"] !== "${{ github.run_id }}" ||
    iconDownload.with?.repository !== "${{ github.repository }}" ||
    iconDownload.with?.path !== "${{ runner.temp }}/mac-icon" ||
    !iconCatalog ||
    iconCatalog.if !== macGuard ||
    !iconCatalog.run?.includes('test -s "$RUNNER_TEMP/mac-icon/Assets.car"') ||
    !(iconWaitIndex + 1 < iconCatalogIndex && iconCatalogIndex < buildIndex) ||
    nativeSteps.filter((step) => step.run?.includes("SYNARA_MAC_ICON_CATALOG=")).length !== 1
  )
    throw new Error(
      "macOS packaging must download only the mac-icon-catalog ID its wait resolved, before packaging.",
    );
  // The restore action downloads by that ID when given one and by name only
  // for jobs that `need` build_portable; both feed the same verified import.
  const restoreAction = (
    parseYaml(
      readFileSync(resolve(repoRoot, ".github/actions/restore-portable-build/action.yml"), "utf8"),
    ) as { runs: { steps: Step[] } }
  ).runs.steps;
  const restoreDownloads = restoreAction.filter((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  const importStep = restoreAction.at(-1);
  const downloadsFor = (artifactId: string) =>
    restoreDownloads.filter((step) =>
      evaluates(
        // GitHub reads the hyphenated input name; JavaScript would subtract.
        { ...step, if: String(step.if).replaceAll("inputs.artifact-id", 'inputs["artifact-id"]') },
        { inputs: { "artifact-id": artifactId } },
      ),
    );
  const byId = downloadsFor("42");
  const byName = downloadsFor("");
  if (
    restoreDownloads.length !== 2 ||
    byId.length !== 1 ||
    byName.length !== 1 ||
    byId[0]!.with?.["artifact-ids"] !== "${{ inputs.artifact-id }}" ||
    byId[0]!.with?.name !== undefined ||
    byId[0]!.with?.["run-id"] !== "${{ github.run_id }}" ||
    byId[0]!.with?.repository !== "${{ github.repository }}" ||
    byName[0]!.with?.name !== "portable-build" ||
    restoreDownloads.some((step) => step.with?.path !== "${{ runner.temp }}/portable-build") ||
    !importStep?.run?.includes(
      'node scripts/import-portable-build.ts "$RUNNER_TEMP/portable-build" "$SOURCE_COMMIT"',
    ) ||
    importStep.if !== undefined
  ) {
    throw new Error("Portable restore must import the resolved artifact ID through verification.");
  }

  const cua = nativeSteps.find((step) => step.uses === "./.github/actions/provision-cua");
  const artifact = nativeSteps.find((step) => step.id === "build_artifact");
  if (!cua || !artifact || nativeSteps.indexOf(cua) >= nativeSteps.indexOf(artifact))
    throw new Error("Every Cua platform must verify its own helper before packaging.");
  // The prepare phase stages everything that reads neither the portable
  // outputs, the icon catalog nor signing inputs while the job waits for
  // them, then packaging continues from its stage. Windows keeps one build step.
  const prepare = stepById("prepare_stage");
  const prepareIndex = nativeSteps.indexOf(prepare);
  const joinsOf = (id: string) => nativeSteps.filter((step) => [step.wait].flat().includes(id));
  const prepareJoins = joinsOf("prepare_stage");
  const prepareWaitIndex = prepareJoins[0] ? nativeSteps.indexOf(prepareJoins[0]) : -1;
  const prepareRun = prepare.run ?? "";
  const backgroundSteps = nativeSteps
    .filter((step) => step.background === true)
    .map((step) => step.id)
    .toSorted();
  if (
    JSON.stringify(backgroundSteps) !==
      JSON.stringify(["appsnap", "cua", "prepare_stage", "ssh_runtime", "ssh_runtime_upload"]) ||
    nativeSteps.some((step) => step.wait !== undefined && typeof step.wait !== "string") ||
    prepare.background !== true ||
    prepare.if !== `inputs.platform != 'win' && ${checkpointGuard}` ||
    prepare["continue-on-error"] !== undefined ||
    !prepareRun.includes('bun run dist:desktop:artifact -- "${args[@]}"') ||
    !prepareRun.includes("--prepare-only") ||
    !prepareRun.includes('--stage-dir "$RUNNER_TEMP/desktop-stage"') ||
    !prepareRun.includes("--skip-build") ||
    /--signed|--check-size-budget|--output-dir|secrets\./.test(prepareRun) ||
    Object.entries(prepare.env ?? {}).some(
      ([key, value]) => /^(?:CSC_|APPLE_|AZURE_)/.test(key) || String(value).includes("secrets."),
    ) ||
    prepareJoins.length !== 1 ||
    !(nativeSteps.indexOf(cua) < prepareIndex) ||
    !(prepareIndex < iconWaitIndex && prepareIndex < waitIndex) ||
    !(portableRestoreIndex < prepareWaitIndex && iconCatalogIndex < prepareWaitIndex) ||
    prepareWaitIndex !== buildIndex - 2 ||
    !stepById("build_artifact").run?.includes(
      'if [[ "${{ inputs.platform }}" != "win" ]]; then\n  args+=(--stage-dir "$RUNNER_TEMP/desktop-stage")\nfi',
    )
  )
    throw new Error(
      "The prepare phase must overlap the input waits without signing inputs, and packaging must wait for it.",
    );
  for (const platform of ["mac", "linux", "win"])
    for (const restored of ["success", "skipped"])
      if (
        evaluates(prepare, {
          inputs: { platform },
          steps: { restore_checkpoint: { outcome: restored } },
        }) !== (platform !== "win" && restored !== "success")
      )
        throw new Error(`Incorrect prepare-phase admission for ${platform} / ${restored}.`);
  // The macOS SSH runtimes are built in the matching packaging legs, only for
  // releases that ship the server tarball. The build starts beside packaging
  // but holds until Apple has the signed app (or packaging ended), so it
  // overlaps the notarization wait; it is joined after provenance so a failed
  // runtime still leaves a verified checkpoint, and its upload overlaps the
  // smoke. Publication checks that all four runtimes arrived.
  const sshAdmission = "inputs.platform == 'mac' && inputs.build_ssh_runtime";
  const sshRuntime = stepById("ssh_runtime");
  const sshIndex = nativeSteps.indexOf(sshRuntime);
  const sshJoins = joinsOf("ssh_runtime");
  const sshJoinIndex = sshJoins[0] ? nativeSteps.indexOf(sshJoins[0]) : -1;
  const sshUpload = stepById("ssh_runtime_upload");
  const sshUploadJoins = joinsOf("ssh_runtime_upload");
  const sshUploadJoinIndex = sshUploadJoins[0] ? nativeSteps.indexOf(sshUploadJoins[0]) : -1;
  const sshRun = (sshRuntime.run ?? "").replace(/\\\n\s*/g, "");
  const sshInputs = (
    parseYaml(platformWorkflow) as {
      on: { workflow_call: { inputs: Record<string, { required?: boolean; type?: string }> } };
    }
  ).on.workflow_call.inputs.build_ssh_runtime;
  const notarySubmission =
    'compgen -G "$RUNNER_TEMP/desktop-stage/app/dist/mac*/.app-notary-*-state/app.zip.json"';
  const packagingEnded = '"$RUNNER_TEMP/desktop-packaging-ended"';
  // Every part of the hold must come before the runtime build starts.
  const packIndex = sshRun.indexOf("node apps/server/scripts/cli.ts pack");
  const holdIndex = sshRun.indexOf('if [[ "$PACKAGING" == "true" ]]; then');
  const holds = (fragment: string) => {
    const at = sshRun.indexOf(fragment, holdIndex);
    return holdIndex >= 0 && at > holdIndex && at < packIndex;
  };
  if (
    sshInputs?.required !== true ||
    sshInputs.type !== "boolean" ||
    sshRuntime.background !== true ||
    sshRuntime.if !== sshAdmission ||
    sshRuntime["continue-on-error"] !== undefined ||
    Object.values(sshRuntime.env ?? {}).some((value) => String(value).includes("secrets.")) ||
    /secrets\.|CSC_|APPLE_|AZURE_/.test(sshRun) ||
    sshRuntime.env?.VERSION !== "${{ inputs.version }}" ||
    sshRuntime.env?.PACKAGING !== "${{ steps.restore_checkpoint.outcome != 'success' }}" ||
    !holds(notarySubmission) ||
    !holds(`[[ -e ${packagingEnded} ]]`) ||
    !holds("((SECONDS >= deadline))") ||
    !holds("sleep 5") ||
    !sshRun.includes(
      'node apps/server/scripts/cli.ts pack --out "$RUNNER_TEMP/release-server" --app-version "$VERSION"',
    ) ||
    !sshRun.includes(
      'node scripts/build-ssh-runtime.ts --server-tarball "$RUNNER_TEMP/release-server/synara-server-${VERSION}.tar.gz" --version "$VERSION" --arch "${{ inputs.arch }}" --platform darwin --out "$RUNNER_TEMP/release-ssh-runtime"',
    ) ||
    !stepById("build_artifact").run?.includes(`; touch ${packagingEnded}' EXIT`) ||
    sshIndex !== buildIndex - 1 ||
    !(portableRestoreIndex < sshIndex) ||
    sshJoins.length !== 1 ||
    sshJoinIndex !== provenanceIndex + 1 ||
    nativeSteps.indexOf(sshUpload) !== sshJoinIndex + 1 ||
    sshUpload.background !== true ||
    sshUpload.if !== sshAdmission ||
    !sshUpload.uses?.startsWith("actions/upload-artifact@") ||
    sshUpload.with?.name !== "ssh-runtime-darwin-${{ inputs.arch }}" ||
    sshUpload.with?.path !== "${{ runner.temp }}/release-ssh-runtime/*" ||
    sshUpload.with?.["if-no-files-found"] !== "error" ||
    sshUpload["continue-on-error"] !== undefined ||
    sshUploadJoins.length !== 1 ||
    !(
      artifactUploadIndex < sshUploadJoinIndex &&
      sshUploadJoinIndex < nativeSteps.indexOf(backupVerify)
    )
  )
    throw new Error(
      "macOS legs must build their SSH runtime during notarization and upload it before finishing, without signing inputs.",
    );
  // A restored checkpoint rebuilds and uploads the runtime; nothing else
  // changes for legs without one.
  for (const platform of ["mac", "linux", "win"])
    for (const sshRuntimeInput of [true, false])
      for (const step of [sshRuntime, sshUpload])
        for (const restored of ["success", "skipped"])
          if (
            evaluates(step, {
              inputs: { platform, build_ssh_runtime: sshRuntimeInput },
              steps: { restore_checkpoint: { outcome: restored } },
            }) !== (platform === "mac" && sshRuntimeInput)
          )
            throw new Error(`Incorrect SSH runtime admission for ${step.name} on ${platform}.`);
  const releaseJobs = (
    parseYaml(workflow) as {
      jobs: Record<
        string,
        {
          if?: string;
          with?: Record<string, string>;
          strategy?: { matrix?: { include?: Array<Record<string, string>> } };
          steps?: Step[];
        }
      >;
    }
  ).jobs;
  const sshLegAdmission = String(releaseJobs.build_mac?.with?.build_ssh_runtime).replace(
    /^\$\{\{\s*|\s*\}\}$/g,
    "",
  );
  for (const buildServer of ["true", "false", ""])
    for (const platform of ["mac", "linux", "win"])
      if (
        Boolean(
          new Function("needs", "matrix", `return ${sshLegAdmission};`)(
            { preflight: { outputs: { build_server: buildServer } } },
            { platform },
          ),
        ) !== (buildServer === "true" && platform === "mac")
      )
        throw new Error(
          `Incorrect SSH runtime admission for ${platform} (build_server=${buildServer}).`,
        );
  const sshMatrix = releaseJobs.build_ssh_runtime?.strategy?.matrix?.include ?? [];
  if (
    JSON.stringify(sshMatrix.map((entry) => `${entry.platform}-${entry.arch}-${entry.runner}`)) !==
    JSON.stringify(["linux-x64-ubuntu-24.04", "linux-arm64-ubuntu-24.04-arm"])
  )
    throw new Error("Only the Linux SSH runtimes may need their own jobs.");
  const publishSteps = releaseJobs.release?.steps ?? [];
  const sshDownloadIndex = publishSteps.findIndex((step) => step.name === "Download SSH runtimes");
  const sshVerifyIndex = publishSteps.findIndex((step) => step.name === "Verify SSH runtimes");
  const sshVerify = publishSteps[sshVerifyIndex];
  if (
    publishSteps[sshDownloadIndex]?.with?.pattern !== "ssh-runtime-*" ||
    sshVerifyIndex !== sshDownloadIndex + 1 ||
    sshVerify?.if !== "needs.preflight.outputs.build_server == 'true'" ||
    sshVerify["continue-on-error"] !== undefined ||
    !sshVerify.run?.includes("for platform in linux darwin; do") ||
    !sshVerify.run.includes("for arch in x64 arm64; do") ||
    !sshVerify.run.includes('sha256sum --check --strict "$runtime.sha256"') ||
    !(
      sshVerifyIndex < publishSteps.findIndex((step) => step.name === "Publish release") &&
      sshVerifyIndex <
        publishSteps.findIndex((step) => step.name === "Publish Synara Remote prerelease")
    )
  )
    throw new Error("Publication must verify all four SSH runtimes before it publishes.");
  // Cua needs only Node, so it provisions beside the workspace install. A
  // checkpoint found by the lookup either restores (no Cua needed) or fails
  // the job, so "no checkpoint found" is the restore guard decided earlier.
  for (const platform of ["mac", "linux", "win"]) {
    for (const checkpoint of ["", "42"]) {
      const needsCua = platform !== "win" && checkpoint === "";
      if (
        evaluates(cua, {
          inputs: { platform },
          steps: { checkpoint_lookup: { outputs: { artifact_id: checkpoint } } },
        }) !== needsCua
      )
        throw new Error(`Incorrect Cua provisioning admission for ${platform} / ${checkpoint}.`);
    }
  }
  const cuaJoins = joinsOf("cua");
  const cuaJoinIndex = cuaJoins[0] ? nativeSteps.indexOf(cuaJoins[0]) : -1;
  const lookupIndex = nativeSteps.indexOf(lookup);
  const bunSetupIndex = nativeSteps.findIndex((step) =>
    step.uses?.startsWith("oven-sh/setup-bun@"),
  );
  if (
    cua.id !== "cua" ||
    cua.background !== true ||
    cua["continue-on-error"] !== undefined ||
    !(lookupIndex < nativeSteps.indexOf(cua) && nativeSteps.indexOf(cua) < bunSetupIndex) ||
    cuaJoins.length !== 1 ||
    cuaJoins[0]!.if !== undefined ||
    !(verifyIndex < cuaJoinIndex && cuaJoinIndex < prepareIndex)
  )
    throw new Error(
      "Cua must provision beside the workspace install and join before the prepare phase reads it.",
    );
  for (const gate of [
    "  quality:\n    name: Quality gates\n    needs: preflight\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n    permissions:\n      contents: read",
    "  server_tests:\n    name: Server tests (${{ matrix.shard }})\n    needs: preflight\n    if: needs.preflight.outputs.quality_gates == 'true'\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n    permissions:\n      contents: read",
    "  web_tests:\n    name: Web tests\n    needs: preflight\n    if: needs.preflight.outputs.quality_gates == 'true'\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n    permissions:\n      contents: read",
    "bunx turbo run test --filter='!@synara/cli' --filter='!@synara/web'\n",
    "bunx turbo run test --filter=@synara/web\n",
    "bunx turbo run test --filter=@synara/cli -- --shard=${{ matrix.shard }}",
  ]) {
    assertContains(workflow, gate, "Expected read-only, sharded quality gates before publication.");
  }
  for (const job of [macBuildJob, buildJob])
    assertContains(
      job,
      "permissions:\n      contents: read",
      "Artifact builds must remain read-only.",
    );
  assertContains(
    readFileSync(resolve(repoRoot, "scripts/lib/release-build-scope.ts"), "utf8"),
    'runner: "macos-15",',
    "Expected the arm64 native release runner to retain the macOS 15 SDK.",
  );
  for (const toolchain of [
    "native_developer_dir=/Applications/Xcode_16.4.app/Contents/Developer",
    "DEVELOPER_DIR: /Applications/Xcode_27.2.app/Contents/Developer",
    "runs-on: xcode-27",
    "name: mac-icon-catalog",
    'echo "SYNARA_MAC_ICON_CATALOG=$RUNNER_TEMP/mac-icon/Assets.car" >> "$GITHUB_ENV"',
  ]) {
    assertContains(
      workflow + platformWorkflow,
      toolchain,
      "Expected separate native and icon release toolchains.",
    );
  }
  assertContains(
    readFileSync(resolve(repoRoot, ".github/actions/provision-cua/action.yml"), "utf8"),
    "pkg-config libssl-dev libx11-dev libxtst-dev libxrandr-dev libxfixes-dev libxrender-dev libxcb-shape0-dev libxcb-xfixes0-dev libxkbcommon-dev libwayland-dev",
    "Expected the Linux release to install the native driver's build dependencies.",
  );
  // Cua preparation reads only its checkout; the paired benchmark alone archives
  // an older baseline commit (scripts/benchmark-cua-build.ts) and needs history.
  const prepareCheckout = (
    parseYaml(workflow) as {
      jobs: Record<string, { steps: Array<{ uses?: string; with?: Record<string, string> }> }>;
    }
  ).jobs.prepare_cua!.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  const fetchDepth = new Function(
    "needs",
    `return ${String(prepareCheckout?.with?.["fetch-depth"]).replace(/^\$\{\{\s*|\s*\}\}$/g, "")};`,
  );
  for (const benchmark of ["true", "false", ""])
    if (
      fetchDepth({ preflight: { outputs: { benchmark_native: benchmark } } }) !==
      (benchmark === "true" ? "0" : "1")
    )
      throw new Error("Cua benchmarks require full history; ordinary Cua preparation does not.");
  assertContains(
    workflow,
    "    permissions:\n      contents: read\n      id-token: write\n    steps:",
    "Expected only CLI publication to combine repository reads with npm OIDC.",
  );
  const workflowDefinition = parseYaml(workflow) as {
    concurrency: { group: string; "cancel-in-progress": boolean };
    jobs: Record<string, { needs: string[]; if: string; permissions?: Record<string, string> }>;
  };
  const releaseQueue = workflowDefinition.concurrency;
  const resolveQueue = new Function(
    "github",
    "inputs",
    `return ${releaseQueue.group.replace(/^\$\{\{\s*|\s*\}\}$/g, "")};`,
  );
  const tagQueue = resolveQueue({ event_name: "push" }, {});
  const manualQueue = resolveQueue({ event_name: "workflow_dispatch" }, { publish_release: true });
  const buildQueue = resolveQueue({ event_name: "workflow_dispatch" }, { publish_release: false });
  if (
    !tagQueue ||
    tagQueue !== manualQueue ||
    tagQueue === buildQueue ||
    releaseQueue["cancel-in-progress"]
  )
    throw new Error("Publication must serialize independently of build-only diagnostics.");
  for (const name of ["release", "publish_cli"]) {
    const publisher = workflowDefinition.jobs[name]!;
    for (const gate of [
      "preflight",
      "quality",
      "web_tests",
      "server_tests",
      "build_portable",
      "restore_mac_icon",
      "build_mac_icon",
      "build_mac",
      "build",
    ])
      if (!publisher.needs.includes(gate))
        throw new Error(`${name} does not directly await ${gate}.`);
    const expression = publisher.if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const hasStatusCheck = /\b(?:always|cancelled|failure|success)\s*\(/.test(expression);
    const evaluate = new Function(
      "needs",
      "vars",
      "cancelled",
      "failure",
      "success",
      "always",
      `return ${expression};`,
    );
    const successfulNeeds = (buildServer = "true") => {
      const needs = Object.fromEntries(
        publisher.needs.map((gate) => [
          gate,
          { result: "success", outputs: {} as Record<string, string> },
        ]),
      );
      needs.preflight!.outputs = {
        publish_release: "true",
        is_prerelease: "false",
        build_server: buildServer,
        build_icon: "true",
      };
      // Baseline: an exact icon catalog miss compiled on xcode-27.
      needs.restore_mac_icon!.outputs = { hit: "" };
      if (name === "release" && buildServer === "false") {
        needs.build_server_tarball!.result = "skipped";
        needs.build_ssh_runtime!.result = "skipped";
      }
      return needs;
    };
    // GitHub adds success() only when the job expression has no status-check function.
    const allows = (needs: ReturnType<typeof successfulNeeds>, cancelled = false) => {
      const success = !cancelled && Object.values(needs).every((gate) => gate.result === "success");
      return (
        (hasStatusCheck || success) &&
        Boolean(
          evaluate(
            needs,
            { SYNARA_PUBLISH_CLI: "1" },
            () => cancelled,
            () => Object.values(needs).some((gate) => gate.result === "failure"),
            () => success,
            () => true,
          ),
        )
      );
    };
    for (const publish of ["true", "false"])
      for (const prerelease of ["true", "false"])
        for (const buildServer of ["true", "false"]) {
          const needs = successfulNeeds(buildServer);
          needs.preflight!.outputs.publish_release = publish;
          needs.preflight!.outputs.is_prerelease = prerelease;
          if (
            allows(needs) !== (publish === "true" && (name === "release" || prerelease === "false"))
          )
            throw new Error(`${name} publication policy changed.`);
        }
    for (const buildServer of ["true", "false"]) {
      const ready = successfulNeeds(buildServer);
      if (!allows(ready) || allows(ready, true))
        throw new Error(`${name} success/cancellation admission changed.`);
      for (const gate of publisher.needs)
        for (const result of ["failure", "cancelled", "skipped", ""]) {
          const needs = successfulNeeds(buildServer);
          needs[gate]!.result = result;
          const intentionalSkip =
            name === "release" &&
            (gate === "build_server_tarball" || gate === "build_ssh_runtime") &&
            buildServer === "false" &&
            result === "skipped";
          if (allows(needs) !== intentionalSkip || allows(needs, true))
            throw new Error(
              `${name} admits incorrect ${gate}=${result} (build_server=${buildServer}).`,
            );
        }
    }
    // The macOS legs import the icon catalog without `needs`, so publication
    // carries the rule they used to: exactly one verified source, an exact
    // restore with the compile skipped or a miss with a successful compile. A
    // hit never excuses a failed restore, and a miss never excuses a missing
    // compile.
    const results = ["success", "failure", "cancelled", "skipped", ""];
    for (const restoreResult of results)
      for (const hit of ["true", ""])
        for (const compileResult of results) {
          const needs = successfulNeeds();
          needs.restore_mac_icon = { result: restoreResult, outputs: { hit } };
          needs.build_mac_icon = { result: compileResult, outputs: {} };
          const oneSource =
            restoreResult === "success" &&
            ((hit === "true" && compileResult === "skipped") ||
              (hit !== "true" && compileResult === "success"));
          if (allows(needs) !== oneSource || allows(needs, true))
            throw new Error(
              `${name} admits restore_mac_icon=${restoreResult} (hit=${hit}) with build_mac_icon=${compileResult}.`,
            );
        }
    // A scope without macOS (build_icon == 'false') skips both icon jobs and
    // can never publish.
    const withoutMac = successfulNeeds();
    withoutMac.preflight!.outputs.build_icon = "false";
    withoutMac.restore_mac_icon = { result: "skipped", outputs: {} };
    withoutMac.build_mac_icon = { result: "skipped", outputs: {} };
    if (allows(withoutMac)) throw new Error(`${name} publishes a scope without the icon catalog.`);
  }
  const serverJob = workflow.slice(
    workflow.indexOf("  build_server_tarball:\n"),
    workflow.indexOf("  release:\n"),
  );
  const serverNeeds = serverJob.match(/    needs: \[(.+)\]/)?.[1]?.split(/,\s*/) ?? [];
  for (const gate of ["preflight", "build_portable"])
    if (!serverNeeds.includes(gate)) throw new Error(`Server artifact does not await ${gate}.`);
  for (const testGate of ["quality", "web_tests", "server_tests"])
    if (serverNeeds.includes(testGate))
      throw new Error(`Server artifact unnecessarily waits for ${testGate}.`);
  assertContains(
    serverJob,
    "permissions:\n      contents: read",
    "Server artifact access must remain read-only.",
  );
  for (const [name, job] of Object.entries(workflowDefinition.jobs))
    if ((job.permissions?.contents === "write") !== (name === "release"))
      throw new Error("Only GitHub release publication may receive contents write access.");
  assertContains(
    workflow,
    "repositories: ${{ github.event.repository.name }}\n          permission-contents: write",
    "Expected release finalization to mint a repository-scoped contents token.",
  );
  assertContains(
    workflow,
    "publish_release:\n        description:",
    "Expected a manual publication opt-in input.",
  );
  assertContains(
    workflow,
    "default: false\n        type: boolean",
    "Expected manual release runs to default to build-only mode.",
  );
  assertContains(
    workflow,
    "publish_release: ${{ steps.release_mode.outputs.publish_release }}",
    "Expected preflight to expose the resolved publication mode.",
  );
  assertContains(
    workflow,
    "needs.preflight.outputs.publish_release == 'true' && vars.SYNARA_PUBLISH_CLI == '1'",
    "Expected CLI publication to require explicit publication mode.",
  );
  assertContains(
    workflow,
    "needs.preflight.outputs.publish_release == 'true' && vars.SYNARA_FINALIZE_RELEASE == '1'",
    "Expected release finalization to require explicit publication mode.",
  );
  assertContains(
    workflow,
    "vars.SYNARA_PUBLISH_CLI == '1' && needs.preflight.outputs.is_prerelease == 'false'",
    "Expected prereleases to be fenced out of the npm latest publish job.",
  );
  assertContains(
    workflow,
    "vars.SYNARA_FINALIZE_RELEASE == '1' && needs.preflight.outputs.is_prerelease == 'false'",
    "Expected prereleases to be fenced out of the version-bump finalize job.",
  );
  assertContains(
    workflow,
    "desktop_flavor: ${{ steps.release_meta.outputs.desktop_flavor }}",
    "Expected preflight to expose the resolved desktop flavor.",
  );
  assertContains(
    packagingJob,
    '--flavor "${{ inputs.desktop_flavor }}"',
    "Expected the desktop matrix to build the resolved flavor.",
  );
  assertContains(
    workflow,
    '--channel "$UPDATE_CHANNEL"',
    "Expected feed prep to emit manifests for the resolved update channel.",
  );
  assertContains(
    workflow,
    "UPDATE_CHANNEL: ${{ needs.preflight.outputs.update_channel }}",
    "Expected feed prep to receive the resolved update channel.",
  );
  assertContains(
    platformWorkflow,
    "--executable-name",
    "Expected packaged startup verification to resolve the flavor's executable name.",
  );
  const iconJob = workflow.slice(
    workflow.indexOf("  build_mac_icon:\n"),
    workflow.indexOf("  prepare_cua:\n"),
  );
  const restoreIconJob = workflow.slice(
    workflow.indexOf("  restore_mac_icon:\n"),
    workflow.indexOf("  build_mac_icon:\n"),
  );
  // Both icon paths select the source through brand-assets.ts for the resolved
  // flavor; scripts/lib/mac-icon-catalog.test.ts pins the selection and actool
  // arguments, so the cached and compiled catalogs cannot drift apart.
  for (const [job, command] of [
    [iconJob, 'node scripts/mac-icon-catalog.ts compile --flavor "$DESKTOP_FLAVOR"'],
    [restoreIconJob, 'node scripts/mac-icon-catalog.ts key --flavor "$DESKTOP_FLAVOR"'],
    [restoreIconJob, 'node scripts/mac-icon-catalog.ts verify --flavor "$DESKTOP_FLAVOR"'],
  ] as const) {
    assertContains(job, command, "Expected the macOS icon catalog to use the resolved flavor.");
    assertContains(
      job,
      "DESKTOP_FLAVOR: ${{ needs.preflight.outputs.desktop_flavor }}",
      "Expected the macOS icon jobs to receive the resolved desktop flavor.",
    );
  }
  assertContains(
    readFileSync(resolve(repoRoot, "scripts/lib/mac-icon-catalog.ts"), "utf8"),
    "desktopIconAssetPaths(flavor).macIconComposer",
    "Expected the icon catalog to compile the flavor's brand-assets.ts Icon Composer source.",
  );
  // The Linux restore holds no signing secret and compiles nothing. Its only
  // cross-run source is the trusted default-branch producer used for Cua.
  assertContains(
    restoreIconJob,
    "    runs-on: ubuntu-24.04\n    timeout-minutes: 10\n    permissions:\n      contents: read\n      actions: read\n",
    "Expected the icon restore to run on Linux with read-only access.",
  );
  assertNotContains(restoreIconJob, "secrets.", "The icon restore must not receive secrets.");
  assertNotContains(restoreIconJob, " compile ", "The icon restore must never compile.");
  assertContains(
    restoreIconJob,
    "const { findCuaArtifact } = await import(`${process.env.GITHUB_WORKSPACE}/apps/desktop/scripts/find-cua-artifact.mjs`);",
    "Expected the icon restore to accept only the trusted producer's artifacts.",
  );
  type IconStep = { id?: string; if?: string; with?: Record<string, string> };
  const iconJobs = (
    parseYaml(workflow) as { jobs: Record<string, { if: string; steps: IconStep[] }> }
  ).jobs;
  const restoreSteps = iconJobs.restore_mac_icon!.steps;
  // The icon-only validation stage must exercise the macOS 26 compile.
  for (const id of ["cache", "persistent"]) {
    const lookup = restoreSteps.find((step) => step.id === id);
    const restores = new Function(
      "needs",
      "steps",
      `return ${lookup?.if?.replace(/\.([a-z]+(?:-[a-z]+)+)/g, '["$1"]')};`,
    );
    for (const packageArtifacts of ["true", "false"])
      if (
        restores(
          { preflight: { outputs: { package_artifacts: packageArtifacts } } },
          { cache: { outputs: { "cache-hit": "" } } },
        ) !==
        (packageArtifacts === "true")
      )
        throw new Error("The icon validation stage must compile instead of restoring.");
  }
  const verifyStep = restoreSteps.find((step) => step.id === "verify");
  const publishStep = restoreSteps.find((step) => step.with?.name === "mac-icon-catalog");
  if (!verifyStep?.if || publishStep?.if !== "steps.verify.outputs.hit == 'true'")
    throw new Error("The restored icon catalog must be published only after verification.");
  // GitHub output names such as cache-hit become bracket access in JavaScript.
  const verifyPredicate = verifyStep.if.replace(/\.([a-z]+(?:-[a-z]+)+)/g, '["$1"]');
  for (const cacheHit of ["true", "false", ""])
    for (const artifactId of ["", "42"]) {
      const verifies = new Function("steps", `return ${verifyPredicate};`)({
        cache: { outputs: { "cache-hit": cacheHit } },
        persistent: { outputs: { "artifact-id": artifactId } },
      });
      if (verifies !== (cacheHit === "true" || artifactId !== ""))
        throw new Error("Every restored icon catalog must be verified, and only those.");
    }
  const compiles = new Function("needs", `return ${iconJobs.build_mac_icon!.if};`);
  for (const buildIcon of ["true", "false"])
    for (const hit of ["true", ""])
      if (
        compiles({
          preflight: { outputs: { build_icon: buildIcon } },
          restore_mac_icon: { outputs: { hit } },
        }) !== (buildIcon === "true" && hit !== "true")
      )
        throw new Error("macOS 26 must compile the icon catalog exactly on an exact-key miss.");
  const collectStep = packagingJob.slice(
    packagingJob.indexOf("  - name: Collect release assets"),
    packagingJob.indexOf("  - name: Verify and record artifact provenance"),
  );
  assertContains(
    collectStep,
    '"release/*.',
    "Expected the collect step to glob the release/ output directory.",
  );
  assertContains(
    platformWorkflow,
    "--output-dir release",
    "Expected every flavor's build to write into the collected release/ directory.",
  );
  assertContains(
    platformWorkflow,
    "SYNARA_PUBLISH_RELEASE: ${{ inputs.publish_release }}",
    "Expected artifact signing admission to know whether artifacts will be published.",
  );
  assertContains(
    platformWorkflow,
    "Publishing macOS artifacts requires every signing and notarization secret.",
    "Expected macOS publication to fail closed when signing is unavailable.",
  );
  assertContains(
    platformWorkflow,
    "Publishing Windows artifacts requires every Azure Trusted Signing secret.",
    "Expected Windows publication to fail closed when signing is unavailable.",
  );
  assertNotContains(
    platformWorkflow,
    "Windows signing is optional",
    "Windows publication must not retain the unsigned-installer fallback.",
  );
  assertContains(
    workflow,
    "node scripts/verify-release-source-provenance.ts",
    "Expected preflight to bind release source provenance before artifact jobs.",
  );
  assertContains(
    workflow,
    "source_commit: ${{ steps.source_provenance.outputs.source_commit }}",
    "Expected the verified source commit to be a preflight output.",
  );
  assertContains(
    workflow,
    "lockfile_sha256: ${{ steps.source_provenance.outputs.lockfile_sha256 }}",
    "Expected the verified lockfile digest to be a preflight output.",
  );
  assertContains(
    platformWorkflow,
    '--source-commit "$SOURCE_COMMIT"',
    "Expected desktop packaging to revalidate the verified source commit.",
  );
  assertContains(
    platformWorkflow,
    '--lockfile-sha256 "$LOCKFILE_SHA256"',
    "Expected desktop packaging to revalidate the verified lockfile digest.",
  );
  assertNotContains(
    workflow,
    "Align package versions to release version",
    "Release jobs must not mutate package versions after source provenance is established.",
  );
  assertContains(
    platformWorkflow,
    "node scripts/write-release-artifact-provenance.ts",
    "Expected every platform lane to prove collected artifacts before upload.",
  );
  assertContains(
    platformWorkflow,
    'mv release-publish/latest-mac.yml "release-publish/latest-mac-${{ inputs.arch }}.yml"',
    "Expected the x64 macOS matrix lane to preserve a distinct updater manifest for merging.",
  );
  assertContains(
    platformWorkflow,
    "APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}",
    "Expected macOS signing admission to pin the post-build Team ID.",
  );
  assertContains(
    platformWorkflow,
    "AZURE_TRUSTED_SIGNING_SUBJECT_DN: ${{ secrets.AZURE_TRUSTED_SIGNING_SUBJECT_DN }}",
    "Expected Windows signing admission to require the exact certificate subject DN.",
  );
  assertContains(
    platformWorkflow,
    '--expected-windows-subject-dn "$EXPECTED_WINDOWS_SUBJECT_DN"',
    "Expected Windows artifact provenance to verify the exact certificate subject DN.",
  );
  assertContains(
    platformWorkflow,
    "AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: ${{ secrets.AZURE_TRUSTED_SIGNING_PUBLISHER_NAME }}",
    "Expected the Windows build to receive the publisher identity that is pinned in the bundle.",
  );
  assertContains(
    platformWorkflow,
    "node scripts/verify-packaged-desktop-startup.ts",
    "Expected every native payload to pass isolated packaged startup before upload.",
  );

  const cliScript = readFileSync(resolve(repoRoot, "apps/server/scripts/cli.ts"), "utf8");
  assertContains(
    cliScript,
    "makeTempDirectoryScoped",
    "Expected CLI publication to build an exclusively owned temporary package tree.",
  );
  assertContains(
    cliScript,
    "cwd: stagedPackageDir",
    "Expected npm publication to run only from the isolated CLI stage.",
  );
  assertContains(
    cliScript,
    "Staged CLI bin target is missing its Node shebang",
    "Expected staged CLI commands to remain executable npm bin entries.",
  );
  assertNotContains(
    cliScript,
    ".publish-bak",
    "CLI publication must not mutate and restore source-tree assets.",
  );

  const desktopBuildConfig = readFileSync(
    resolve(repoRoot, "apps/desktop/tsdown.config.mts"),
    "utf8",
  );
  assertContains(
    desktopBuildConfig,
    "__SYNARA_WINDOWS_UPDATER_PUBLISHER__",
    "Expected the Windows updater publisher identity to be compiled into the main bundle.",
  );

  const updaterSecurity = readFileSync(
    resolve(repoRoot, "apps/desktop/src/electronUpdaterSecurity.ts"),
    "utf8",
  );
  assertNotContains(
    updaterSecurity,
    "return feedPublisherNames",
    "Runtime signature verification must not trust publisher names from mutable updater config.",
  );

  // Synara Beta is retired: no job may cut or tag a new beta release.
  assertNotContains(
    workflow,
    "cut_next_beta",
    "Synara Beta is retired; the release workflow must not cut beta tags.",
  );
  assertNotContains(
    workflow,
    "SYNARA_AUTO_BETA",
    "Synara Beta is retired; the release workflow must not read SYNARA_AUTO_BETA.",
  );
}

function verifyDesktopStageLockAuthority(): void {
  const buildScript = readFileSync(resolve(repoRoot, "scripts/build-desktop-artifact.ts"), "utf8");
  const gitAttributes = readFileSync(resolve(repoRoot, ".gitattributes"), "utf8");
  assertContains(
    gitAttributes,
    "bun.lock text eol=lf",
    "Expected bun.lock to retain byte-identical LF endings on every release runner.",
  );
  assertContains(
    buildScript,
    "bun install --frozen-lockfile --ignore-scripts --linker hoisted",
    "Expected macOS and Linux desktop staging to install from the repository's frozen workspace lockfile.",
  );
  assertContains(
    buildScript,
    'if (platform === "win")',
    "Expected Windows staging to use its explicit Bun lockfile-workaround path.",
  );
  assertContains(
    buildScript,
    "bun install --omit=dev --ignore-scripts --linker hoisted",
    "Expected Windows staging to omit dev dependencies without Bun's implicitly frozen production mode.",
  );
  assertNotContains(
    buildScript,
    "--production --frozen-lockfile",
    "Desktop staging must avoid Bun's divergent frozen production-workspace lockfile resolution.",
  );
  assertNotContains(
    buildScript,
    "bun install --production",
    "Windows staging must not use Bun's production flag because it implicitly forces frozen mode.",
  );
  assertNotContains(
    buildScript,
    "--filter @synara/",
    "Desktop staging must not use Bun workspace filters because filtered hoisted installs can diverge from bun.lock.",
  );
  assertContains(
    buildScript,
    'npm rebuild node-pty --foreground-scripts --prefix ${path.join(stageAppDir, "node_modules", "node-pty")}',
    "Expected Linux desktop staging to build only node-pty after the script-free frozen install.",
  );
  assertNotContains(
    buildScript,
    "npm rebuild --foreground-scripts",
    "Desktop staging must never enable every dependency lifecycle script.",
  );
  assertNotContains(
    buildScript,
    "bun pm trust --all",
    "Desktop staging must never trust every dependency lifecycle script.",
  );
  assertContains(
    buildScript,
    'createRequire(new URL("./package.json", import.meta.url))',
    "Expected desktop packaging to resolve dependencies from the owning scripts workspace.",
  );
  assertContains(
    buildScript,
    'requireFromScriptsWorkspace.resolve("electron-builder/cli.js")',
    "Expected desktop packaging to resolve electron-builder across Bun hoisting layouts.",
  );
  assertContains(
    buildScript,
    "`${process.execPath} ${electronBuilderCliPath}",
    "Expected desktop packaging to invoke electron-builder through Node without platform-specific bin shims.",
  );
  assertNotContains(
    buildScript,
    "electron-builder.cmd",
    "Desktop packaging must not depend on a Windows bin shim that Bun may hoist elsewhere.",
  );
  assertContains(
    buildScript,
    "synaraCommitHash: commitHash",
    "Expected the staged package to carry its exact source commit.",
  );
  assertContains(
    buildScript,
    "synaraLockfileSha256: resolvedLockfileSha256",
    "Expected the staged package to carry its repository lockfile digest.",
  );
  assertContains(
    buildScript,
    "synaraWindowsPublisherSubject: resolvedBuildConfig.windowsPublisherSubject",
    "Expected signed Windows packages to carry the independently configured certificate subject DN.",
  );

  // Release CI runs the prepare phase while the portable build, the icon
  // catalog and the signing step are still ahead, so it must read none of them.
  const prepareStart = buildScript.indexOf("const prepareDesktopStage = ");
  const prepareEnd = buildScript.indexOf("const buildDesktopArtifact = ");
  if (prepareStart < 0 || prepareEnd <= prepareStart)
    throw new Error("Expected a separate desktop prepare phase before packaging.");
  const preparePhase = buildScript.slice(prepareStart, prepareEnd);
  for (const stage of [
    '"cua-provision"',
    '"appsnap-helper"',
    '"window-material-addon"',
    '"cloudflared-provision"',
    '"production-dependencies"',
  ])
    assertContains(preparePhase, stage, `Expected the prepare phase to stage ${stage}.`);
  for (const input of [
    "dist-electron",
    "serverDist",
    "desktopDist",
    "apps/server/dist",
    "SYNARA_PORTABLE_BUILD_MANIFEST",
    "verifyPortableBuild",
    "assertPlatformBuildResources",
    "SYNARA_MAC_ICON_CATALOG",
    "createBuildConfig",
    "signed",
    "CSC_",
    "APPLE_",
    "AZURE_",
    "electron-packaging",
  ])
    assertNotContains(
      preparePhase,
      input,
      `The desktop prepare phase must not read ${input}; it runs before that input exists.`,
    );

  const lockfile = readFileSync(resolve(repoRoot, RELEASE_LOCKFILE_PATH), "utf8");
  const packagesSectionOffset = lockfile.indexOf('\n  "packages": {');
  if (packagesSectionOffset < 0) {
    throw new Error("Expected bun.lock to contain a packages section.");
  }
  const workspaceImporters = lockfile.slice(0, packagesSectionOffset);
  for (const manifestPath of RELEASE_WORKSPACE_MANIFEST_PATHS) {
    const workspacePath = manifestPath === "package.json" ? "" : dirname(manifestPath);
    if (!workspaceImporters.includes(`${JSON.stringify(workspacePath)}: {`)) {
      throw new Error(`Expected ${manifestPath} to have a matching importer in bun.lock.`);
    }
  }
}

const tempRoot = mkdtempSync(join(tmpdir(), "synara-release-smoke-"));

try {
  verifyCanonicalIdentity();
  await verifyReleaseWorkflowSafety();
  verifyDesktopStageLockAuthority();
  copyWorkspaceManifestFixture(tempRoot);

  execFileSync(
    process.execPath,
    [
      resolve(repoRoot, "scripts/update-release-package-versions.ts"),
      "9.9.9-smoke.0",
      "--root",
      tempRoot,
    ],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  execFileSync("bun", ["install", "--lockfile-only", "--ignore-scripts"], {
    cwd: tempRoot,
    stdio: "inherit",
  });

  const lockfile = readFileSync(resolve(tempRoot, "bun.lock"), "utf8");
  assertContains(
    lockfile,
    `"version": "9.9.9-smoke.0"`,
    "Expected bun.lock to contain the smoke version.",
  );

  const { arm64Path, x64Path } = writeMacManifestFixtures(tempRoot);
  execFileSync(
    process.execPath,
    [resolve(repoRoot, "scripts/merge-mac-update-manifests.ts"), arm64Path, x64Path],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  const mergedManifest = readFileSync(arm64Path, "utf8");
  assertContains(
    mergedManifest,
    "Synara-9.9.9-smoke.0-arm64.zip",
    "Merged manifest is missing the arm64 asset.",
  );
  assertContains(
    mergedManifest,
    "Synara-9.9.9-smoke.0-x64.zip",
    "Merged manifest is missing the x64 asset.",
  );
  assertNotContains(
    mergedManifest,
    ".dmg",
    "macOS updater manifests must describe only the finalized ZIP artifacts.",
  );

  console.log("Release smoke checks passed.");
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
