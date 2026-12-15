// FILE: release-smoke.ts
// Purpose: Smoke-tests release identity, the release workflows' publication and
//          qualification gates (by evaluating their real conditions), version
//          alignment and merged macOS updater manifests.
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
  const readText = (path: string) =>
    readFileSync(resolve(repoRoot, path), "utf8").replaceAll("\r\n", "\n");
  type Step = {
    name?: string;
    id?: string;
    uses?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
    background?: boolean;
    wait?: string | string[];
    "timeout-minutes"?: number;
    "continue-on-error"?: boolean | string;
  };
  type Job = {
    name?: string;
    if?: string;
    needs?: string[];
    "runs-on"?: string;
    "timeout-minutes"?: number;
    permissions?: Record<string, string>;
    with?: Record<string, string>;
    steps?: Step[];
  };
  type Workflow = {
    on: Record<string, { inputs?: Record<string, { type?: string; default?: unknown }> }>;
    permissions?: Record<string, string>;
    concurrency?: { group: string; "cancel-in-progress": boolean };
    jobs: Record<string, Job>;
  };
  const workflow = readText(".github/workflows/release.yml");
  const platformWorkflow = readText(".github/workflows/release-platform.yml");
  const release = parseYaml(workflow) as Workflow;
  const platform = parseYaml(platformWorkflow) as Workflow;
  const jobs = release.jobs;
  // Evaluates a real workflow expression. GitHub output names such as
  // cache-hit become bracket access, since JavaScript would subtract.
  const evaluate = (expression: unknown, context: Record<string, unknown>): boolean => {
    if (expression === undefined) throw new Error("Missing conditional admission.");
    const source = String(expression)
      .replace(/^\$\{\{\s*|\s*\}\}$/g, "")
      .replace(/\.([a-z]+(?:-[a-z]+)+)/g, '["$1"]');
    return Boolean(
      new Function(...Object.keys(context), `return ${source};`)(...Object.values(context)),
    );
  };

  // Least privilege: nothing by default, contents write only for the GitHub
  // release, npm OIDC only for the CLI publish, and reads everywhere else.
  if (JSON.stringify(release.permissions) !== "{}")
    throw new Error("Expected the release workflow to deny GITHUB_TOKEN permissions by default.");
  for (const [name, job] of [
    ...Object.entries(jobs),
    ["release-platform", { permissions: platform.permissions }] as const,
  ])
    for (const [scope, access] of Object.entries(job.permissions ?? {}))
      if (
        access !== "read" &&
        !(name === "release" && scope === "contents" && access === "write") &&
        !(name === "publish_cli" && scope === "id-token" && access === "write")
      )
        throw new Error(`${name} must not receive ${scope}: ${access}.`);
  if (
    jobs.release?.permissions?.contents !== "write" ||
    jobs.publish_cli?.permissions?.["id-token"] !== "write"
  )
    throw new Error("Expected GitHub and npm publication to keep their write grants.");
  const appToken = jobs.finalize?.steps?.find((step) => step.id === "app_token")?.with ?? {};
  if (
    appToken.repositories !== "${{ github.event.repository.name }}" ||
    Object.keys(appToken)
      .filter((key) => key.startsWith("permission-"))
      .join() !== "permission-contents" ||
    appToken["permission-contents"] !== "write"
  )
    throw new Error("Expected release finalization to mint a repository-scoped contents token.");

  // Manual runs default to build-only; tags and explicit opt-in publish, and
  // build-only diagnostics never hold the publishing queue.
  const publishInput = release.on.workflow_dispatch?.inputs?.publish_release;
  if (publishInput?.type !== "boolean" || publishInput.default !== false)
    throw new Error("Expected manual release runs to default to build-only mode.");
  const publishMode = jobs.preflight?.steps?.find((step) => step.id === "release_mode")?.env
    ?.PUBLISH_RELEASE;
  for (const event_name of ["push", "workflow_dispatch"])
    for (const publish_release of [true, false])
      if (
        evaluate(publishMode, { github: { event_name }, inputs: { publish_release } }) !==
        (event_name === "push" || publish_release)
      )
        throw new Error("Publication must follow the tag push or the explicit manual opt-in.");
  const queue = (event_name: string, publish_release?: boolean) =>
    new Function(
      "github",
      "inputs",
      `return ${release.concurrency!.group.replace(/^\$\{\{\s*|\s*\}\}$/g, "")};`,
    )({ event_name }, { publish_release });
  if (
    !queue("push") ||
    queue("push") !== queue("workflow_dispatch", true) ||
    queue("push") === queue("workflow_dispatch", false) ||
    release.concurrency!["cancel-in-progress"]
  )
    throw new Error("Publication must serialize independently of build-only diagnostics.");

  // Packaging, qualification and upload share one runner per platform.
  const platformJobs = Object.values(platform.jobs);
  if (platformJobs.length !== 1)
    throw new Error("Successful packaging and qualification must share one runner.");
  const nativeSteps = platformJobs[0]!.steps ?? [];
  const packagingMinutes = platformJobs[0]!["timeout-minutes"];
  const stepById = (id: string): Step => {
    const step = nativeSteps.find((step) => step.id === id);
    if (!step) throw new Error(`Missing native release step ${id}.`);
    return step;
  };
  const indexOfStep = (predicate: (step: Step) => boolean) => nativeSteps.findIndex(predicate);
  const joinsOf = (id: string) => nativeSteps.filter((step) => [step.wait].flat().includes(id));
  const defenderIndex = indexOfStep(
    (step) => step.run?.startsWith("./scripts/verify-windows-defender.ps1") === true,
  );
  const startupIndex = indexOfStep(
    (step) => step.run?.includes("node scripts/verify-packaged-desktop-startup.ts") === true,
  );
  const uploadIndex = indexOfStep(
    (step) => step.with?.name === "desktop-${{ inputs.platform }}-${{ inputs.arch }}",
  );
  const defender = nativeSteps[defenderIndex];
  const startup = nativeSteps[startupIndex];
  if (
    !defender ||
    !startup ||
    !(defenderIndex < startupIndex && startupIndex < uploadIndex) ||
    startup.if !== undefined ||
    startup["continue-on-error"] !== undefined ||
    (defender["continue-on-error"] !== undefined && defender["continue-on-error"] !== false)
  )
    throw new Error(
      "Defender and the startup smoke must qualify every installer before its artifact upload.",
    );
  for (const os of ["win", "mac", "linux"])
    if (evaluate(defender.if, { inputs: { platform: os } }) !== (os === "win"))
      throw new Error(`Incorrect Defender routing for ${os}.`);
  const evidence = nativeSteps.find(
    (step) => step.with?.name === "windows-defender-${{ inputs.arch }}",
  );
  for (const outcome of ["success", "failure", "cancelled", "skipped"])
    if (
      evaluate(evidence?.if, {
        inputs: { platform: "win" },
        steps: { [defender.id!]: { outcome } },
        always: () => true,
      }) !==
      (outcome !== "skipped")
    )
      throw new Error(`Incorrect Defender evidence upload after ${outcome} scan.`);

  // The publisher takes each leg's artifact, which exists only after its smoke.
  const publishSteps = jobs.release?.steps ?? [];
  const publishIndex = (name: string) => publishSteps.findIndex((step) => step.name === name);
  const desktopDownload = publishSteps[publishIndex("Download qualified desktop artifacts")];
  const desktopJoin = publishSteps.findIndex((step) => step.wait === "desktop_assets");
  if (
    !desktopDownload?.uses?.startsWith("actions/download-artifact@") ||
    desktopDownload.id !== "desktop_assets" ||
    desktopDownload.background !== true ||
    desktopDownload.with?.path !== "release-assets" ||
    !(
      publishSteps.indexOf(desktopDownload) < publishIndex("Setup Node") &&
      publishIndex("Verify SSH runtimes") < desktopJoin &&
      desktopJoin < publishIndex("Merge macOS updater manifests")
    ) ||
    desktopDownload.with?.pattern !== "desktop-*" ||
    desktopDownload.if !== undefined ||
    desktopDownload["continue-on-error"] !== undefined ||
    publishSteps.some((step) => step.with?.["artifact-ids"] !== undefined)
  )
    throw new Error(
      "Publication must consume the artifact each packaging leg smoked and uploaded.",
    );

  // Resumed packaging and the startup smoke import shared runtime code, so
  // frozen, script-free dependencies must be present before either verifier.
  const verificationIndex = indexOfStep((step) =>
    /node scripts\/verify-(?:release-artifact-checkpoint|packaged-desktop-startup)\.ts/.test(
      step.run ?? "",
    ),
  );
  const preparation = nativeSteps.slice(0, verificationIndex);
  const bunIndex = preparation.findIndex((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
  const install = preparation.find((step) => /^bun install\b/.test(step.run?.trim() ?? ""));
  const installArgs = install?.run?.replace(/\\\n/g, " ").trim().split(/\s+/) ?? [];
  if (
    bunIndex < 0 ||
    preparation.indexOf(install!) <= bunIndex ||
    preparation[bunIndex]?.if ||
    install?.if ||
    preparation[bunIndex]?.with?.["bun-version-file"] !== "package.json" ||
    !installArgs.includes("--frozen-lockfile") ||
    !installArgs.includes("--ignore-scripts") ||
    // The startup smoke imports the server's supervised process teardown.
    (installArgs.includes("--filter") && !installArgs.includes("'!@synara/marketing'"))
  )
    throw new Error(
      "Source verification requires unconditional pinned Bun and frozen, script-free dependencies.",
    );

  // A retry restores only a verified checkpoint from this run; a fresh attempt
  // builds. Restore, build, provenance and qualification keep their order.
  const lookup = stepById("checkpoint_lookup");
  if (
    evaluate(lookup.if, { github: { run_attempt: 1 } }) ||
    !evaluate(lookup.if, { github: { run_attempt: 2 } })
  )
    throw new Error("Checkpoint lookup must run only on retries.");
  const restore = nativeSteps.find(
    (step) => step.with?.["artifact-ids"] === "${{ steps.checkpoint_lookup.outputs.artifact_id }}",
  );
  if (
    !restore ||
    restore.with?.["run-id"] !== "${{ github.run_id }}" ||
    restore.with?.repository !== "${{ github.repository }}"
  )
    throw new Error("Checkpoint download must be bound to the current run and repository.");
  for (const artifact_id of ["", "42"])
    for (const step of [restore, stepById("restore_checkpoint")])
      if (
        evaluate(step.if, { steps: { checkpoint_lookup: { outputs: { artifact_id } } } }) !==
        Boolean(artifact_id)
      )
        throw new Error("Checkpoint restore/verification admission mismatch.");
  const verifyIndex = nativeSteps.indexOf(stepById("restore_checkpoint"));
  const buildIndex = nativeSteps.indexOf(stepById("build_artifact"));
  const provenanceIndex = nativeSteps.indexOf(stepById("provenance"));
  if (
    !(nativeSteps.indexOf(restore) < verifyIndex && verifyIndex < buildIndex) ||
    !(buildIndex < provenanceIndex && provenanceIndex < defenderIndex)
  )
    throw new Error("Restore, build, provenance and qualification order is unsafe.");
  const hexStep = nativeSteps.find((step) => step.name === "Download verified Hex helper");
  if (!hexStep || nativeSteps.indexOf(hexStep) >= buildIndex) {
    throw new Error("The pinned Hex helper must be fetched before packaging.");
  }
  for (const required of [
    "--if-supported",
    'echo "SYNARA_HEX_ENGINE_DIR=$out" >> "$GITHUB_ENV"',
    'if [[ -d "$out" ]]',
    "packages/hex-stt/scripts/fetch-engine.ts",
  ]) {
    assertContains(hexStep.run ?? "", required, "Hex release provisioning is incomplete.");
  }
  // A restored checkpoint skips the entire build, except the macOS SSH runtime
  // and the portable import it reads; a miss keeps the full path.
  const sshInputSteps = new Set(["portable_build", "ssh_runtime"]);
  for (const os of ["mac", "win", "linux"])
    for (const step of nativeSteps.slice(verifyIndex + 1, provenanceIndex + 1)) {
      if (step.wait !== undefined) {
        const joined = [step.wait].flat().map((id) => stepById(id));
        if (step.if !== undefined || joined.some((background) => background.background !== true))
          throw new Error(`${step.name} must join background steps without its own condition.`);
        continue;
      }
      const runs = (outcome: string, build_ssh_runtime = false) =>
        evaluate(step.if, {
          inputs: { platform: os, build_ssh_runtime },
          steps: { restore_checkpoint: { outcome } },
        });
      if (runs("success")) throw new Error(`Restored ${os} checkpoint repeats ${step.name}.`);
      const sshInput =
        sshInputSteps.has(step.id ?? "") ||
        step.uses === "./.github/actions/restore-portable-build";
      if (runs("success", true) !== (sshInput && (os === "mac" || step.id !== "ssh_runtime")))
        throw new Error(`Restored ${os} checkpoint with an SSH runtime runs ${step.name}.`);
      if (step.id === "build_artifact" && !runs("skipped"))
        throw new Error("Checkpoint miss must build.");
    }
  const backupVerify = stepById("checkpoint_backup_verify");
  for (const step of nativeSteps.slice(0, nativeSteps.indexOf(backupVerify))) {
    if (step["continue-on-error"] !== undefined && step["continue-on-error"] !== false)
      throw new Error(`Release failures must not be ignored by ${step.name}.`);
    if (step !== evidence && /\b(?:always|cancelled|failure|success)\s*\(/.test(step.if ?? ""))
      throw new Error(`Normal release step ${step.name} must retain implicit success admission.`);
  }
  for (const step of [backupVerify, stepById("restore_checkpoint")])
    if (!step.run?.includes("node scripts/verify-release-artifact-checkpoint.ts"))
      throw new Error("Checkpoint transfer requires the full identity and byte verifier.");
  const backupUpload = nativeSteps.find((step) =>
    step.with?.name?.startsWith("candidate-desktop-"),
  );
  if (!backupUpload) throw new Error("Missing failed-attempt checkpoint persistence.");
  for (const failed of [false, true])
    for (const cancelled of [false, true]) {
      const status = { failure: () => failed, cancelled: () => cancelled };
      for (const provenance of ["success", "failure", "skipped"])
        for (const restored of ["success", "skipped"])
          if (
            evaluate(backupVerify.if, {
              ...status,
              steps: {
                provenance: { outcome: provenance },
                restore_checkpoint: { outcome: restored },
              },
            }) !== (failed && !cancelled && provenance === "success" && restored !== "success")
          )
            throw new Error(
              "Checkpoint backup must be limited to verified, freshly built failure payloads.",
            );
      for (const verified of ["success", "failure", "skipped"])
        if (
          evaluate(backupUpload.if, {
            ...status,
            steps: { checkpoint_backup_verify: { outcome: verified } },
          }) !== (failed && !cancelled && verified === "success")
        )
          throw new Error(
            "Checkpoint upload must not run on success, cancellation or changed bytes.",
          );
    }
  // Run the actual GitHub lookup script against an API boundary fixture; the
  // response includes unrelated and expired artifacts to catch a broad lookup.
  const executeLookup = new Function(
    "github",
    "context",
    "process",
    "core",
    `return (async () => { ${lookup.with?.script} })();`,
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
            const live = { name: "candidate-desktop-mac-x64", expired: false };
            return [
              { id: 11, name: "other", expired: false },
              { id: 12, name: "candidate-desktop-mac-x64", expired: true },
              ...(scenario !== "miss" ? [{ id: 13, ...live }] : []),
              ...(scenario === "duplicate" ? [{ id: 14, ...live }] : []),
            ];
          },
        },
        { repo: { owner: "owner", repo: "repo" }, runId: 123 },
        { env: { CHECKPOINT_NAME: "candidate-desktop-mac-x64" } },
        { setOutput: (key: string, value: unknown) => (outputs[key] = value) },
      );
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    const expectedError = {
      "api-error": "expected API failure",
      duplicate: "More than one checkpoint matches this platform in this run.",
    }[scenario];
    if (
      !listedCurrentRun ||
      errorMessage !== (expectedError ?? "") ||
      (!expectedError && outputs.artifact_id !== (scenario === "miss" ? "" : 13))
    )
      throw new Error(`Incorrect checkpoint lookup result for ${scenario}.`);
  }

  // Packaging legs need only preflight: they install and provision while the
  // icon catalog and portable JavaScript are produced, then wait in-job.
  for (const [name, scopeOutput] of [
    ["build_mac", "package_mac"],
    ["build", "package_non_mac"],
  ] as const) {
    const job = jobs[name]!;
    if (JSON.stringify(job.needs) !== '["preflight"]')
      throw new Error(`${name} packaging must depend only on preflight.`);
    const admits = (result: string, selected: string, cancelled = false) =>
      evaluate(job.if, {
        needs: { preflight: { result, outputs: { [scopeOutput]: selected } } },
        cancelled: () => cancelled,
      });
    if (!admits("success", "true")) throw new Error(`Valid ${name} packaging is blocked.`);
    if (admits("success", "true", true) || admits("success", "false"))
      throw new Error(`${name} packaging admitted a cancelled or unselected scope.`);
    for (const result of ["failure", "cancelled", "skipped", ""])
      if (admits(result, "true"))
        throw new Error(`${name} packaging admitted preflight=${result}.`);
  }
  // Only the arm64 macOS leg builds its SSH runtime in the packaging job; the
  // Intel leg sets the release time, so darwin-x64 has its own job.
  for (const platformValue of ["mac", "linux", "win"])
    for (const arch of ["arm64", "x64"])
      for (const build_server of ["true", "false", ""])
        if (
          evaluate(jobs.build_mac!.with?.build_ssh_runtime, {
            needs: { preflight: { outputs: { build_server } } },
            matrix: { platform: platformValue, arch },
          }) !== (build_server === "true" && platformValue === "mac" && arch === "arm64")
        )
          throw new Error(`Incorrect SSH runtime admission for ${platformValue} ${arch}.`);
  const sshJobTargets = (
    jobs.build_ssh_runtime as unknown as {
      strategy: { matrix: { include: Array<Record<string, string>> } };
    }
  ).strategy.matrix.include
    .map((leg) => `${leg.platform}-${leg.arch}`)
    .toSorted();
  if (JSON.stringify(sshJobTargets) !== JSON.stringify(["darwin-x64", "linux-arm64", "linux-x64"]))
    throw new Error("Every SSH runtime outside the arm64 macOS leg needs a build_ssh_runtime leg.");

  // Without `needs` on their producers, packaging waits for this attempt's
  // artifacts itself and imports exactly the ID each wait resolved. The
  // deadline outlasts its producers one after the other; the step and the job
  // outlast the deadline.
  const checkpointGuard = "steps.restore_checkpoint.outcome != 'success'";
  const verifyArtifactWait = (artifact: string, id: string, guard: string, producers: string[]) => {
    const waits = nativeSteps.filter((step) =>
      step.run?.includes(`scripts/wait-for-run-artifact.ts --artifact ${artifact} `),
    );
    const wait = waits[0];
    const minutes = Number(wait?.run?.match(/ --timeout-minutes (\d+)$/)?.[1]);
    const producerMinutes = producers.map((job) => jobs[job]?.["timeout-minutes"] ?? NaN);
    if (
      waits.length !== 1 ||
      producers.some((job) => !wait?.run?.includes(` --producer-job "${jobs[job]?.name}"`)) ||
      wait?.id !== id ||
      wait.if !== guard ||
      wait["continue-on-error"] !== undefined ||
      wait.background !== undefined ||
      !(verifyIndex < nativeSteps.indexOf(wait)) ||
      nativeSteps.some((step) => step.with?.name === artifact) ||
      !(minutes > producerMinutes.reduce((sum, value) => sum + value, 0)) ||
      !((wait["timeout-minutes"] ?? 0) > minutes) ||
      !((packagingMinutes ?? 0) > (wait["timeout-minutes"] ?? 0))
    )
      throw new Error(`Packaging must wait, bounded, for this attempt's ${artifact} artifact.`);
    return nativeSteps.indexOf(wait);
  };
  const portableGuard = `${checkpointGuard} || inputs.build_ssh_runtime`;
  const portableWaitIndex = verifyArtifactWait("portable-build", "portable_build", portableGuard, [
    "build_portable",
  ]);
  const portableRestoreIndex = indexOfStep(
    (step) => step.uses === "./.github/actions/restore-portable-build",
  );
  const portableRestore = nativeSteps[portableRestoreIndex];
  if (
    portableRestore?.if !== portableGuard ||
    portableRestore.with?.["artifact-id"] !== "${{ steps.portable_build.outputs.artifact_id }}" ||
    portableWaitIndex + 1 !== portableRestoreIndex ||
    !(portableRestoreIndex < buildIndex)
  )
    throw new Error("Packaging must import the portable-build artifact ID its wait resolved.");
  // The icon catalog has two producers: the Linux restore on an exact hit, the
  // xcode-27 compile after a miss.
  const macGuard = `inputs.platform == 'mac' && ${checkpointGuard}`;
  const iconWaitIndex = verifyArtifactWait("mac-icon-catalog", "mac_icon", macGuard, [
    "restore_mac_icon",
    "build_mac_icon",
  ]);
  const iconDownload = nativeSteps[iconWaitIndex + 1];
  const iconCatalogIndex = indexOfStep(
    (step) => step.run?.includes("SYNARA_MAC_ICON_CATALOG=") === true,
  );
  if (
    !iconDownload?.uses?.startsWith("actions/download-artifact@") ||
    iconDownload.if !== macGuard ||
    iconDownload.with?.["artifact-ids"] !== "${{ steps.mac_icon.outputs.artifact_id }}" ||
    iconDownload.with?.["run-id"] !== "${{ github.run_id }}" ||
    iconDownload.with?.repository !== "${{ github.repository }}" ||
    nativeSteps[iconCatalogIndex]?.if !== macGuard ||
    !(iconWaitIndex + 1 < iconCatalogIndex && iconCatalogIndex < buildIndex)
  )
    throw new Error("macOS packaging must import only the icon catalog ID its wait resolved.");
  // The restore action downloads by that ID when given one and by name only
  // for jobs that `need` build_portable; both feed the same verified import.
  const restoreAction = (
    parseYaml(readText(".github/actions/restore-portable-build/action.yml")) as {
      runs: { steps: Step[] };
    }
  ).runs.steps;
  const restoreDownloads = restoreAction.filter((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  const downloadsFor = (artifactId: string) =>
    restoreDownloads.filter((step) => evaluate(step.if, { inputs: { "artifact-id": artifactId } }));
  const [byId] = downloadsFor("42");
  const [byName] = downloadsFor("");
  const importStep = restoreAction.at(-1);
  if (
    restoreDownloads.length !== 2 ||
    downloadsFor("42").length !== 1 ||
    downloadsFor("").length !== 1 ||
    byId?.with?.["artifact-ids"] !== "${{ inputs.artifact-id }}" ||
    byId.with?.["run-id"] !== "${{ github.run_id }}" ||
    byName?.with?.name !== "portable-build" ||
    !importStep?.run?.includes("node scripts/import-portable-build.ts") ||
    importStep.if !== undefined
  )
    throw new Error("Portable restore must import the resolved artifact ID through verification.");

  // Cua needs only Node, so it provisions beside the workspace install unless
  // a checkpoint was found, and joins before the prepare phase reads it.
  const cua = stepById("cua");
  const prepare = stepById("prepare_stage");
  const prepareIndex = nativeSteps.indexOf(prepare);
  const cuaJoinIndex = nativeSteps.indexOf(joinsOf("cua")[0]!);
  for (const os of ["mac", "linux", "win"])
    for (const artifact_id of ["", "42"])
      if (
        evaluate(cua.if, {
          inputs: { platform: os },
          steps: { checkpoint_lookup: { outputs: { artifact_id } } },
        }) !== (os !== "win" && artifact_id === "")
      )
        throw new Error(`Incorrect Cua provisioning admission for ${os} / ${artifact_id}.`);
  if (
    cua.uses !== "./.github/actions/provision-cua" ||
    cua.background !== true ||
    joinsOf("cua").length !== 1 ||
    !(nativeSteps.indexOf(lookup) < nativeSteps.indexOf(cua)) ||
    !(nativeSteps.indexOf(cua) < nativeSteps.indexOf(install!)) ||
    !(verifyIndex < cuaJoinIndex && cuaJoinIndex < prepareIndex)
  )
    throw new Error(
      "Cua must provision beside the workspace install and join before the prepare phase.",
    );
  const appsnap = stepById("appsnap");
  const appsnapJoin = nativeSteps.indexOf(joinsOf("appsnap")[0]!);
  if (
    appsnap.uses !== "./.github/actions/appsnap-helper" ||
    appsnap.with?.["save-cache"] !== undefined ||
    appsnap.background !== true ||
    joinsOf("appsnap").length !== 1 ||
    !(nativeSteps.indexOf(lookup) < nativeSteps.indexOf(appsnap)) ||
    !(nativeSteps.indexOf(appsnap) < nativeSteps.indexOf(install!)) ||
    !(verifyIndex < appsnapJoin && appsnapJoin < prepareIndex)
  )
    throw new Error("The read-only Swift helper restore must finish before staging.");
  for (const os of ["mac", "linux", "win"])
    for (const artifact_id of ["", "42"])
      if (
        evaluate(appsnap.if, {
          inputs: { platform: os },
          steps: { checkpoint_lookup: { outputs: { artifact_id } } },
        }) !== (os === "mac" && artifact_id === "")
      )
        throw new Error(`Incorrect Swift helper restore for ${os} / ${artifact_id}.`);

  // The prepare phase overlaps the input waits, so it reads no signing input,
  // and packaging continues from it after both imports.
  const prepareJoinIndex = nativeSteps.indexOf(joinsOf("prepare_stage")[0]!);
  if (
    prepare.background !== true ||
    !prepare.run?.includes("--prepare-only") ||
    !prepare.run.includes('--stage-dir "$RUNNER_TEMP/desktop-stage"') ||
    !stepById("build_artifact").run?.includes('--stage-dir "$RUNNER_TEMP/desktop-stage"') ||
    /--signed|secrets\./.test(prepare.run) ||
    Object.entries(prepare.env ?? {}).some(
      ([key, value]) => /^(?:CSC_|APPLE_|AZURE_)/.test(key) || String(value).includes("secrets."),
    ) ||
    joinsOf("prepare_stage").length !== 1 ||
    !(prepareIndex < iconWaitIndex && prepareIndex < portableWaitIndex) ||
    !(portableRestoreIndex < prepareJoinIndex && iconCatalogIndex < prepareJoinIndex) ||
    !(prepareJoinIndex < buildIndex)
  )
    throw new Error(
      "The prepare phase must overlap the input waits without signing inputs, and packaging must wait for it.",
    );
  for (const os of ["mac", "linux", "win"])
    for (const outcome of ["success", "skipped"])
      if (
        evaluate(prepare.if, {
          inputs: { platform: os },
          steps: { restore_checkpoint: { outcome } },
        }) !==
        (outcome !== "success")
      )
        throw new Error(`Incorrect prepare-phase admission for ${os} / ${outcome}.`);

  // The macOS SSH runtimes are built during notarization in the matching
  // packaging legs, without signing inputs, joined after provenance so a failed
  // runtime still leaves a verified checkpoint, and uploaded before the leg ends.
  const sshRuntime = stepById("ssh_runtime");
  const sshUpload = stepById("ssh_runtime_upload");
  const sshJoinIndex = nativeSteps.indexOf(joinsOf("ssh_runtime")[0]!);
  const sshUploadJoinIndex = nativeSteps.indexOf(joinsOf("ssh_runtime_upload")[0]!);
  if (
    sshRuntime.background !== true ||
    sshUpload.background !== true ||
    /secrets\.|CSC_|APPLE_|AZURE_/.test(JSON.stringify(sshRuntime)) ||
    !(portableRestoreIndex < nativeSteps.indexOf(sshRuntime)) ||
    !(nativeSteps.indexOf(sshRuntime) < buildIndex) ||
    !(provenanceIndex < sshJoinIndex && sshJoinIndex < nativeSteps.indexOf(sshUpload)) ||
    !(uploadIndex < sshUploadJoinIndex) ||
    !(sshUploadJoinIndex < nativeSteps.indexOf(backupVerify))
  )
    throw new Error("macOS legs must build and upload their SSH runtime without signing inputs.");
  for (const os of ["mac", "linux", "win"])
    for (const build_ssh_runtime of [true, false])
      for (const step of [sshRuntime, sshUpload])
        for (const outcome of ["success", "skipped"])
          if (
            evaluate(step.if, {
              inputs: { platform: os, build_ssh_runtime },
              steps: { restore_checkpoint: { outcome } },
            }) !== (os === "mac" && build_ssh_runtime)
          )
            throw new Error(`Incorrect SSH runtime admission for ${step.name} on ${os}.`);
  const sshVerifyIndex = publishIndex("Verify SSH runtimes");
  for (const build_server of ["true", "false"])
    if (
      evaluate(publishSteps[sshVerifyIndex]?.if, {
        needs: { preflight: { outputs: { build_server } } },
      }) !==
      (build_server === "true")
    )
      throw new Error("Publication must verify the SSH runtimes whenever it ships the server.");
  if (
    !(publishIndex("Download SSH runtimes") < sshVerifyIndex) ||
    !(sshVerifyIndex < publishIndex("Publish release")) ||
    !(sshVerifyIndex < publishIndex("Publish Synara Remote prerelease"))
  )
    throw new Error("Publication must verify all four SSH runtimes before it publishes.");

  // Both publishers await every gate directly and publish only on success:
  // the quality gates, every package, and exactly one verified icon source.
  for (const name of ["release", "publish_cli"]) {
    const publisher = jobs[name]!;
    const needsList = publisher.needs ?? [];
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
      if (!needsList.includes(gate)) throw new Error(`${name} does not directly await ${gate}.`);
    const hasStatusCheck = /\b(?:always|cancelled|failure|success)\s*\(/.test(publisher.if ?? "");
    type Needs = Record<string, { result: string; outputs: Record<string, string> }>;
    const successfulNeeds = (build_server = "true"): Needs => {
      const needs: Needs = Object.fromEntries(
        needsList.map((gate) => [gate, { result: "success", outputs: {} }]),
      );
      needs.preflight!.outputs = {
        publish_release: "true",
        is_prerelease: "false",
        build_server,
        package_mac: "true",
      };
      // Baseline: an exact icon catalog miss compiled on xcode-27.
      needs.restore_mac_icon!.outputs = { hit: "" };
      if (name === "release" && build_server === "false") {
        needs.build_server_tarball!.result = "skipped";
        needs.build_ssh_runtime!.result = "skipped";
      }
      return needs;
    };
    // GitHub adds success() only when the job expression has no status-check function.
    const allows = (needs: Needs, cancelled = false) => {
      const success = !cancelled && Object.values(needs).every((gate) => gate.result === "success");
      return (
        (hasStatusCheck || success) &&
        evaluate(publisher.if, {
          needs,
          vars: { SYNARA_PUBLISH_CLI: "1" },
          cancelled: () => cancelled,
          failure: () => Object.values(needs).some((gate) => gate.result === "failure"),
          success: () => success,
          always: () => true,
        })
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
      for (const gate of needsList)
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
    // A hit never excuses a failed restore, and a miss never excuses a missing compile.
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
    // A scope without macOS skips both icon jobs and can never publish.
    const withoutMac = successfulNeeds();
    withoutMac.preflight!.outputs.package_mac = "false";
    withoutMac.restore_mac_icon = { result: "skipped", outputs: {} };
    withoutMac.build_mac_icon = { result: "skipped", outputs: {} };
    if (allows(withoutMac)) throw new Error(`${name} publishes a scope without the icon catalog.`);
  }
  // Finalization bumps versions on main only after a published final release.
  for (const publish_release of ["true", "false"])
    for (const is_prerelease of ["true", "false"])
      for (const SYNARA_FINALIZE_RELEASE of ["1", ""])
        if (
          evaluate(jobs.finalize?.if, {
            needs: { preflight: { outputs: { publish_release, is_prerelease } } },
            vars: { SYNARA_FINALIZE_RELEASE },
          }) !==
          (publish_release === "true" &&
            is_prerelease === "false" &&
            SYNARA_FINALIZE_RELEASE === "1")
        )
          throw new Error("Release finalization must follow publication of a final release only.");
  // The server tarball waits for the portable build, not the test gates.
  const serverNeeds = jobs.build_server_tarball?.needs ?? [];
  if (
    !serverNeeds.includes("preflight") ||
    !serverNeeds.includes("build_portable") ||
    ["quality", "web_tests", "server_tests"].some((gate) => serverNeeds.includes(gate))
  )
    throw new Error("The server tarball must await only preflight and the portable build.");

  // The Linux icon restore holds no secret, compiles nothing and accepts only
  // the trusted default-branch producer's artifacts.
  const restoreIcon = jobs.restore_mac_icon!;
  const restoreIconText = JSON.stringify(restoreIcon);
  if (
    !restoreIcon["runs-on"]?.startsWith("ubuntu-") ||
    restoreIconText.includes("secrets.") ||
    restoreIconText.includes(" compile ") ||
    !restoreIconText.includes("apps/desktop/scripts/find-cua-artifact.mjs")
  )
    throw new Error("The icon restore must run on Linux without secrets or compilation.");
  const restoreIconStep = (id: string) => restoreIcon.steps?.find((step) => step.id === id);
  const iconPublish = restoreIcon.steps?.find((step) => step.with?.name === "mac-icon-catalog");
  if (iconPublish?.if !== "steps.verify.outputs.hit == 'true'")
    throw new Error("The restored icon catalog must be published only after verification.");
  for (const cacheHit of ["true", "false", ""])
    for (const artifactId of ["", "42"]) {
      const steps = {
        cache: { outputs: { "cache-hit": cacheHit } },
        persistent: { outputs: { "artifact-id": artifactId } },
      };
      if (
        evaluate(restoreIconStep("verify")?.if, { steps }) !==
        (cacheHit === "true" || artifactId !== "")
      )
        throw new Error("Every restored icon catalog must be verified, and only those.");
      if (evaluate(restoreIconStep("persistent")?.if, { steps }) !== (cacheHit !== "true"))
        throw new Error("Only an exact cache miss may look for a persistent icon catalog.");
    }
  for (const package_mac of ["true", "false"])
    for (const hit of ["true", ""])
      if (
        evaluate(jobs.build_mac_icon?.if, {
          needs: {
            preflight: { outputs: { package_mac } },
            restore_mac_icon: { outputs: { hit } },
          },
        }) !== (package_mac === "true" && hit !== "true")
      )
        throw new Error("macOS 26 must compile the icon catalog exactly on an exact-key miss.");

  // Flavor, provenance and signing gates the steps above do not execute.
  const iconCommands = workflow.match(/node scripts\/mac-icon-catalog\.ts \w+ [^\n]*/g) ?? [];
  if (
    iconCommands.length === 0 ||
    iconCommands.some((command) => !command.includes('--flavor "$DESKTOP_FLAVOR"'))
  )
    throw new Error("Expected every macOS icon catalog command to use the resolved flavor.");
  for (const [source, fragment, message] of [
    [
      platformWorkflow,
      '--flavor "${{ inputs.desktop_flavor }}"',
      "packaging to build the resolved flavor",
    ],
    [
      platformWorkflow,
      "--executable-name",
      "startup verification to launch the flavor's executable",
    ],
    [
      workflow,
      '--channel "$UPDATE_CHANNEL"',
      "feed preparation to use the resolved update channel",
    ],
    [
      workflow,
      "node scripts/verify-release-source-provenance.ts",
      "preflight to bind release source provenance",
    ],
    [
      platformWorkflow,
      '--source-commit "$SOURCE_COMMIT"',
      "packaging to revalidate the source commit",
    ],
    [
      platformWorkflow,
      '--lockfile-sha256 "$LOCKFILE_SHA256"',
      "packaging to revalidate the lockfile digest",
    ],
    [
      platformWorkflow,
      "node scripts/write-release-artifact-provenance.ts",
      "every leg to prove its artifacts",
    ],
    [
      platformWorkflow,
      '--expected-windows-subject-dn "$EXPECTED_WINDOWS_SUBJECT_DN"',
      "Windows provenance to verify the certificate subject",
    ],
    [
      platformWorkflow,
      "SYNARA_PUBLISH_RELEASE: ${{ inputs.publish_release }}",
      "signing admission to know about publication",
    ],
    [
      platformWorkflow,
      "Publishing macOS artifacts requires every signing and notarization secret.",
      "macOS publication to fail closed without signing",
    ],
    [
      platformWorkflow,
      "Publishing Windows artifacts requires every Azure Trusted Signing secret.",
      "Windows publication to fail closed without signing",
    ],
  ] as const)
    assertContains(source, fragment, `Expected ${message}.`);
  assertNotContains(
    platformWorkflow,
    "Windows signing is optional",
    "Windows publication must not retain the unsigned-installer fallback.",
  );
  // Synara Beta is retired: no job may cut or tag a new beta release.
  for (const retired of ["cut_next_beta", "SYNARA_AUTO_BETA"])
    assertNotContains(workflow, retired, `Synara Beta is retired; remove ${retired}.`);

  const cliScript = readText("apps/server/scripts/cli.ts");
  for (const [fragment, message] of [
    ["makeTempDirectoryScoped", "CLI publication to build an exclusively owned package tree"],
    ["cwd: stagedPackageDir", "npm publication to run only from the isolated CLI stage"],
    ["Staged CLI bin target is missing its Node shebang", "staged CLI commands to stay executable"],
  ] as const)
    assertContains(cliScript, fragment, `Expected ${message}.`);
  assertNotContains(
    cliScript,
    ".publish-bak",
    "CLI publication must not mutate and restore source-tree assets.",
  );
  assertContains(
    readText("apps/desktop/tsdown.config.mts"),
    "__SYNARA_WINDOWS_UPDATER_PUBLISHER__",
    "Expected the Windows updater publisher identity to be compiled into the main bundle.",
  );
  assertNotContains(
    readText("apps/desktop/src/electronUpdaterSecurity.ts"),
    "return feedPublisherNames",
    "Runtime signature verification must not trust publisher names from mutable updater config.",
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
