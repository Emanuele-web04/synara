# Release Checklist

This document covers publishing desktop releases from one tag and targeted
build-only diagnosis. An ordinary release uses one publication run after its
version, release notes and lockfile are final.

## What the workflow does

- Triggers:
  - Manual dispatch defaults to build-only validation and uploads workflow artifacts without publishing anything.
  - A pushed tag matching `v*.*.*` publishes after successful builds.
  - Manual publication requires the explicit `publish_release=true` input.
- Runs lint, typecheck and every test in parallel with native preparation and
  packaging. Every packaging leg starts after exact-source preflight, installs and
  prepares its Cua input while portable JavaScript builds, and then waits in-job
  for this attempt's `portable-build` artifact (see
  [CI setup](../.github/CI.md#portable-build-wait-in-the-packaging-job)). The
  macOS legs also wait in-job for this attempt's `mac-icon-catalog` instead of
  needing the icon jobs (see
  [CI setup](../.github/CI.md#macos-legs-start-at-preflight-december-11)).
  Native packaging runs independently of `quality`, `web_tests` and
  `server_tests`. Both GitHub and npm publication depend directly on successful
  `quality`, `web_tests`, all `server_tests` shards, `build_portable`, the icon
  jobs (an exact restore with the compile skipped, or a miss and a successful
  compile) and native artifact jobs. Narrow `native`, `icon`, and `js` validation stages cannot publish
  and omit these full-suite gates.
- Builds portable JavaScript once, verifies its source/lockfile/settings and
  output checksums on each consumer, and stages native dependencies per platform.
  On macOS and Linux, `build-desktop-artifact.ts --prepare-only --stage-dir DIR`
  stages Cua, the native helpers, cloudflared and the production install while
  the job still waits for the portable build and the icon catalog; packaging
  then continues from that stage with `--stage-dir DIR` (see
  [CI setup](../.github/CI.md#desktop-stage-prepared-during-the-input-waits-december-11)).
  The prepare phase receives no signing input. Local builds keep using one
  invocation.
- Builds five artifacts in parallel:
  - macOS `arm64` DMG
  - macOS `x64` DMG, built on a native Intel runner (`macos-15-intel`). Every
    Mach-O in the app must carry the `x86_64` slice. Like every other leg, the
    packaging job runs the startup smoke on the app it built and uploads the
    artifact only after it passes (see
    [CI setup](../.github/CI.md#intel-qualification-in-the-packaging-job)).
    A cross-built x64 app would need a separate job on Intel hardware again:
    under Rosetta 2 the app took 135 seconds to over 180 seconds to start.
  - Linux `x64` AppImage
  - Linux `arm64` AppImage on `ubuntu-24.04-arm`. It runs on a native arm64 host
    because `node-pty` and the patched Cua driver compile for the host, and the
    arm64 leg fails the release if it cannot build.
  - Windows `x64` NSIS installer
- Each platform calls `release-platform.yml` with one native job that builds,
  signs/notarizes where required, records verified provenance, runs Defender on
  Windows and packaged startup smoke, then uploads the qualified `desktop-*`
  artifact on the same runner. A first successful attempt creates no candidate
  checkpoint and needs no second runner or candidate upload/download.
- If a later step fails after provenance has been validated, the failure handler
  rechecks the candidate's integrity before retaining
  `candidate-desktop-PLATFORM-ARCH` for 30 days. A retry of the same run and SHA
  can restore that verified candidate and skip packaging; see
  [release recovery](#resume-a-failed-release) for the limits.
- Publishes one versioned GitHub Release with all produced files.
  - On stable production releases, a non-blocking post-publish step (`scripts/mirror-release-to-r2.ts`) mirrors the five platform installers (`.dmg`, `.exe`, `.AppImage`) to Cloudflare R2 (`synara-releases` → `https://downloads.trysynara.com/releases/<tag>/<file>`), publishes `releases/latest.json` atomically after upload verification, and prunes older mirrored releases beyond the latest two so storage stays within the 10 GB R2 Free Tier. Requires `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` repository secrets; if absent or if R2 fails, GitHub publication still succeeds and `/install` automatically falls back to GitHub Releases.
  - Versions with a suffix after `X.Y.Z` (for example `1.2.3-alpha.1`) are published as GitHub prereleases.
  - A `beta` prerelease identifier (`vX.Y.Z-beta.N`) is rejected. Synara Beta has been retired: release preflight (`resolveReleaseUpdatePolicy` in `scripts/lib/release-update-policy.ts`) fails such a tag before any build or publication instead of resolving it to another lane. Existing `v*-beta.N` tags stay in the repository history; the migration lineage check still reads them.
  - A `remote` prerelease identifier (`vX.Y.Z-remote.N`) selects **Synara Remote**, a separate early-access app and `remote` update lane. From Remote .14, publication requires macOS ARM64, Windows x64 and Linux x64 artifacts and the three `remote` manifests, with no `latest` aliases. Windows has a dedicated NSIS GUID and Linux a dedicated executable/window class. These releases never become Latest, publish the CLI or alter Stable data. See [Synara Remote](remote.md#identity).
  - Stable clean-lane releases are GitHub Latest; the 0.4.x compatibility release remains historical.
- Publishes default `latest*.yml` metadata plus byte-identical `synara*.yml` aliases on every stable release so existing packaged binaries keep working.
- Keeps the historical 0.4.x compatibility release unchanged; current stable payloads stay on their own GitHub Latest release.
- Publishes prerelease installers only on their versioned GitHub prerelease; prereleases never replace the stable `synara` update manifests.
- Publishes the CLI package (`apps/server`, npm package `@synara/cli`) with OIDC trusted publishing.
- Attaches `synara-ssh-runtime-<version>-<linux|darwin>-<x64|arm64>.tar.gz` and `.sha256` to every release that builds the server tarball. `scripts/build-ssh-runtime.ts` ships the official Node binary for the runner's exact Node version (checked against nodejs.org's SHASUMS256) and installs the packed CLI's production dependencies on native macOS runners or inside `node:<major>-bullseye` on each architecture's runner. The image only compiles; its frozen Node is never shipped. The Linux runtimes have their own jobs; each macOS runtime is built inside the matching macOS packaging leg from the server tarball that leg packs from the verified portable outputs, while Apple notarizes the app (see [CI setup](../.github/CI.md#macos-ssh-runtimes-in-the-packaging-legs-december-11)). Publication fails unless all four runtimes are present and match their `.sha256`. Synara Remote releases build no server tarball, so they publish no SSH runtime, and Remote hides SSH hosts. Desktop-managed SSH hosts copy this archive; a release without it cannot set up SSH hosts.
- Published macOS artifacts must be signed. Windows publication currently uses
  an explicit version-scoped unsigned exception; otherwise Azure signing is
  required. Build-only runs may produce unsigned artifacts when signing secrets
  are unavailable.

## Desktop flavors

Synara ships one public desktop app, **Synara** (Stable), from `main`. The other
flavors are separate identities with their own data homes and update paths:
**Synara Remote** (packaged early access, see [Synara Remote](remote.md)),
**Canary** (local source build, see the [Canary guide](canary.md)), **Cua** and
development builds. Synara Beta has been retired; already-installed Beta apps
keep their own `~/.synara-beta` data and receive no further updates, and Synara
never reads, imports or migrates that data.

```bash
bun run dist:desktop:artifact -- --platform mac --target dmg --arch arm64 --flavor remote
```

`--flavor` accepts `production` (default), `canary`, `cua`, or `remote`, and the
`SYNARA_DESKTOP_FLAVOR` env var is equivalent. The packaged `package.json` embeds the
resolved flavor (`synaraDesktopFlavor`), so a packaged build cannot silently lose its
identity at runtime; on packaged builds the embedded value wins over the env var.

### Pre-release features

`packages/shared/src/betaFeatures.ts` holds `BETA_ONLY_FEATURES`, the single
list of features that ship in pre-release builds but not in Stable (the
historical name is kept). `isBetaFeatureEnabled` turns a listed feature off only
for the `production` desktop flavor; Remote, Cua, Canary, development, and
non-desktop hosts keep it. The list is currently empty. Mates and Inbox chat
recaps keep their Beta label and Alto requirement in Stable. SSH Hosts are also
labeled Beta in Stable, with the same local-only setup and SSH authentication.
Remote does not ship the SSH runtime.

To put a feature behind the list:

- Add its key to `BETA_ONLY_FEATURES`.
- Gate it on the server, which is authoritative: resolve the host flavor with
  `desktopFlavorFromBundleId(process.env[SYNARA_DESKTOP_BUNDLE_ID_ENV])` and
  refuse the capability there, not just in the UI.
- Hide it on the web with a constant built from
  `desktopFlavorFromProtocol(window.location.protocol, import.meta.env.DEV)` —
  hide entry points rather than disabling them, and coerce any persisted or
  replayed value to off so stale state cannot re-arm the feature.
- Keep any migrations or persisted fields additive and inert on Stable.

Promote a feature to Stable by deleting its entry; every gate resolves itself.

## Database upgrade safety

Released main builds such as v1.1.0 recorded migrations 1–135 and 141 while
reserving slots 136–140. This exact history upgrades automatically after a
recovery backup is saved. Unknown divergent histories require explicit consent.
Backup validation and interrupted-migration recovery apply to both paths.

On imported installations, migration 152 detects pairing and session
tables that use `scopes` in place of Synara’s `role`. It keeps those records in
archive tables and creates the tables Synara uses for new pairing codes and
sessions. The Mac can then issue a new invitation through **Settings → Devices**.

## Updater release gate

Before publication, exercise the updater in an isolated packaged build from the exact candidate. Verify initialization and an update check, then download, install, and relaunch through a controlled feed on the platform being qualified. Record the source commit, version, platform, feed and result. A normal packaged startup smoke or a mocked module test is not evidence that the updater can initialize or install. If an earlier installed version cannot start its updater, document the one-time manual in-place recovery; do not describe that upgrade as automatic.

## Desktop auto-update notes

- Runtime updater: `electron-updater` in `apps/desktop/src/main.ts`.
- Paired iOS clients can check, download, and request a confirmed restart through the desktop updater on packaged macOS builds, including Stable and Remote. The app keeps its existing release channel and artifact verification. Running chats and tasks block installation; development builds and unsupported platforms do not expose update control.
- Update UX:
  - Background checks run on startup delay + interval.
  - New updates are prepared/downloaded in the background after detection; install/restart stays manual.
  - The desktop UI shows a rocket update button while preparing and switches to an install action once the update is ready.
- Provider: GitHub Releases (`provider: github`) configured at build time.
- Repository visibility: public. The authenticated private-repository provider does not honor custom channel filenames.
- Runtime channel: `synara` for stable builds, `remote` for Synara Remote (resolved by `desktopUpdateChannel` in `packages/shared/src/desktopIdentity.ts`). Stable clean-lane releases publish both `latest` and `synara` metadata. Remote releases publish only the `remote` manifests, and Remote builds run with `allowPrerelease=true` so they follow their own prerelease feed.
- Already-installed Synara Beta apps keep running but receive no further updates: no `beta` manifests are published any more, and their updater only accepts `*-beta.*` versions.
- Repository slug source:
  - `SYNARA_DESKTOP_UPDATE_REPOSITORY` (format `owner/repo`), if set.
  - otherwise `GITHUB_REPOSITORY` from GitHub Actions.
- Required Synara release assets for updater:
  - platform installers (`.exe`, `.dmg`, `.AppImage`, plus macOS `.zip` for Squirrel.Mac update payloads)
  - `synara-mac.yml`, `synara.yml`, and `synara-linux.yml` metadata, plus
    `synara-linux-arm64.yml` on clean releases: electron-updater appends the
    architecture to Linux manifest names (x64 keeps `-linux`, arm64 uses
    `-linux-arm64`), so each Linux architecture owns exactly one feed
  - every clean-lane stable release includes the `synara*` manifests and the
    default `latest*` manifests: `latest-mac.yml`, `latest.yml`,
    `latest-linux.yml`, and `latest-linux-arm64.yml`. The pinned 0.4.x
    compatibility release stays on the x64 trio because it predates arm64.
    electron-builder writes the arm64 name itself; the `latest-linux-arm64.yml`
    fallback is kept beside the channel copy.
  - `*.blockmap` files, except the macOS update ZIP, which uses a full-archive payload
- Enforced upgrade path:
  - Stable clean Synara releases are created with `make_latest=true` and carry the default `latest*` manifests and the dedicated `synara*` aliases, including the architecture-suffixed arm64 Linux manifest, in the versioned release.
  - The historical 0.4.x compatibility release remains available for predecessor migration and is never overwritten by a clean-lane release.
  - Clean releases do not mirror payloads onto the historical compatibility release, so the 0.4.x line remains immutable.
  - Clean-release publication fails closed if either the default Latest manifests or the dedicated `synara` aliases are missing.
- Production desktop builds omit web/server/desktop source maps by default to keep update payloads small. Set `SYNARA_WEB_SOURCEMAP=1`, `SYNARA_SERVER_SOURCEMAP=1`, or `SYNARA_DESKTOP_SOURCEMAP=1` only for a diagnostic release that needs them.
- macOS metadata note:
  - Installed macOS apps persist alternate icon choices using `NSWorkspace` custom-icon metadata, and reapply the saved choice on launch after an update. Default removes the override so the bundled icon follows system appearance. This requires a writable app bundle; development Electron bundles are not customized.
  - Custom icons leave signed `Contents` unchanged, but add Finder metadata that `codesign --verify --strict` rejects on a customized installation. Validate pristine distribution artifacts with the strict checks below. A local notarized app copy retained normal signature verification and Gatekeeper acceptance after customization; signed release/update testing must still cover this path.
  - The DMG release path asks electron-builder for the DMG only. The app is
    notarized and stapled before the DMG is built. While Apple notarizes the
    DMG, the finalizer creates the updater ZIP once from that app with `ditto`
    and writes its `latest-mac.yml` hash/size for each architecture; there is no
    preliminary ZIP or ZIP blockmap to generate and discard. Both must succeed
    before any artifact leaves the stage.
  - The workflow merges the per-arch macOS metadata, then keeps the merged manifest as `latest-mac.yml` and copies it to `synara-mac.yml` for stable releases.
  - Finalization verifies Electron framework symlinks, extracts the ZIP and
    validates the extracted app signature before accepting the updater artifact.
    Retained older stages with existing metadata are updated to the final ZIP
    bytes, and any stale `.zip.blockmap` is removed.
  - macOS updater downloads intentionally use the full zip payload so Squirrel.Mac installs the exact signed archive validated by release build.
- Local smoke test:
  - Run `bun run release:smoke:mac-update -- --skip-build --build-version 0.1.5` on macOS after local desktop/server/web dist files exist.
  - The smoke builds a mock update artifact, validates manifest hash/size, serves a HEAD-only local endpoint, confirms the manifest and zip are addressable without downloading the zip body, then cleans up its temp output.
  - Boolean env flags for release scripts accept `true/false`, `1/0`, `yes/no`, and `on/off`; CLI flags are still preferred for repeatable local commands.

## 0) npm OIDC trusted publishing setup (CLI)

The workflow publishes the CLI with `bun publish` from `apps/server` after bumping
the package version to the release tag version.

Checklist:

1. Confirm the npm account controls the `@synara` scope and can publish `@synara/cli`.
2. In npm package settings, configure Trusted Publisher:
   - Provider: GitHub Actions
   - Repository: this repo
   - Workflow file: `.github/workflows/release.yml`
   - Environment (if used): match your npm trusted publishing config
3. Ensure npm account and org policies allow trusted publishing for the package.
4. Create release tag `vX.Y.Z` and push; workflow will:
   - set `apps/server/package.json` version to `X.Y.Z`
   - build web + server
   - run `bun publish --access public`

## Synara notes

- Every stable versioned release must include both the default `latest` updater metadata and the dedicated `synara` aliases alongside its installers.
- The published release title should read `Synara vX.Y.Z`.
- By default, the first-party desktop release path does not require CLI publish or post-release version-bump automation.
- Optional jobs stay disabled unless repository variables enable them:
  - `SYNARA_PUBLISH_CLI=1`
  - `SYNARA_FINALIZE_RELEASE=1`

## 1) Build-only native CI validation

Use build-only mode when investigating a native failure or qualifying changes to
packaging, signing or the release workflow. It is not a prerequisite for every
release: a full build-only run followed by a tag run builds the installers twice.
The tag run already performs the publication gates. Build-only artifacts are not
automatically promoted into a later tag run.

Build-only mode produces workflow artifacts and local updater metadata without
creating a tag, GitHub Release, npm publication, or version-bump commit, or changing
public updater feeds. Finalize the candidate version and lockfile first, then use
the smallest platform and stage that can answer the diagnostic question.

1. Push the release-candidate branch so GitHub Actions can check it out.
2. Start the workflow in build-only mode:
   - `gh workflow run release.yml --ref BRANCH -f version=X.Y.Z -f publish_release=false`
3. Wait for `.github/workflows/release.yml` to finish.
4. Confirm preflight and all five native matrix builds pass.
5. Download the workflow artifacts and sanity-check installation on each OS.

To publish from a manual dispatch instead of a tag push, select the existing
release tag and pass `publish_release=true`. Publishing from a branch is refused.
Use only one publication trigger; do not dispatch again after pushing a tag that
already started the workflow.
The public updater repository lookup runs only when publication is enabled;
build-only validation does not need that GitHub API check.

For one-platform qualification, add `-f platform=mac-arm64`, `mac-x64`,
`linux-x64`, `linux-arm64`, or `win-x64`. `-f stage=artifact` (the default) still
runs quality gates, packaging, provenance checks, and isolated startup smoke for
that platform. `linux-arm64` builds on `ubuntu-24.04-arm`.

For a narrower diagnosis:

```bash
gh workflow run release.yml --ref BRANCH -f version=X.Y.Z -f publish_release=false -f platform=linux-x64 -f stage=native
gh workflow run release.yml --ref BRANCH -f version=X.Y.Z -f publish_release=false -f platform=mac-arm64 -f stage=icon
gh workflow run release.yml --ref BRANCH -f version=X.Y.Z -f publish_release=false -f stage=js
gh workflow run release.yml --ref BRANCH -f version=X.Y.Z -f publish_release=false -f stage=preflight
```

`stage=preflight` runs only the quality gates (lint, typecheck and every test
package, with the server suite in three shards) on Ubuntu runners. Use it to
measure or debug the gates without native builds, packaging or publication.

For a paired cold Cua build comparison, add `-f cua_benchmark_baseline=FULL_COMMIT`
to a single-Mac `stage=native` invocation. The baseline must use the same Cua
source/version/native revision/compiler. This experiment bypasses artifact caches,
builds baseline then candidate on the same runner with separate empty Cargo/target
directories, and uploads Cargo timing reports, native linkage and isolated daemon
probe results. It checks that only the baseline emits the unused SDK dynamic
library. No app packaging or publication runs; the native job is capped at 25 minutes.
Validate both archived inputs locally before considering a CI dispatch:

```bash
node scripts/benchmark-cua-build.ts FULL_COMMIT /tmp/cua-benchmark-inputs --prepare-only
```

This preparation check includes the license, patch checksum and instrumentation
for both snapshots and performs no native compilation or network operation.
The [first paired attempt](release-build-optimization.md#sdk-only-follow-up-attempt)
failed before reaching the candidate and does not establish an SDK build speedup.

`native` verifies the pinned Cua artifact/source path only; `icon` compiles the
macOS catalog only, on macOS 26 and never from the cache; `js` builds and records
portable outputs only. These stages
do not qualify an installer or provider runtime. Publication rejects any scope
other than `platform=all, stage=artifact` and still requires every desktop gate.
Server tarball preparation starts after exact-source preflight and portable
JavaScript, independently of quality checks and server tests. GitHub publication
still waits for the tarball, every desktop job and both test gates.

### Release build caches and measurements

See [build optimization evidence](release-build-optimization.md) for the measured
baseline, signed Intel CI comparison, local measurements, remaining validation,
and timing interpretation.

`.github/workflows/cua-release-cache.yml` builds a credential-free Cua cache on
relevant changes to `main` and daily, with a default-branch guard, for every
release Cua leg (macOS arm64 and x64, Linux x64 and arm64). Each successful
producer also retains the verified unsigned directory as a workflow artifact for
30 days, outside the Actions cache quota. Daily preparation detects runner image,
SDK and library drift even when source files are unchanged. The same workflow
compiles the macOS icon catalog for each Icon Composer source; see
[macOS release toolchains](#macos-release-toolchains). To warm new inputs before
a release, dispatch it on the default branch:

```bash
gh workflow run cua-release-cache.yml --ref main
```

Release tags restore only exact keys. GitHub scopes caches by ref: a cache made
on one release tag cannot seed the next tag, whereas the default-branch cache is
visible to release jobs. On an exact cache miss, consumers look for the exact
fingerprint in retained artifacts from a successful run of this producer on the
default branch in the same repository. Forks, PR events, other workflows, expired
artifacts and partial keys cannot supply binaries. Missing/stale artifacts compile
pinned source; unavailable trust metadata and corrupt selected artifacts fail
closed. PR workflows do not populate this cache. Keys cover the
pinned release manifest, all patches, provisioning/validation/cache logic, actual
Rust/compiler/OS/architecture/Xcode/SDK identity, Linux development packages, and
build flags. Arbitrary compiler overrides/wrappers are rejected. Signing keys,
certificates, signed release bundles and user state are never cached.

Each restore checks the build key, existing executable provenance/checksum and
Mach-O/ELF identity, plus all Linux sidecar checksums. Non-exact matches are
discarded before a source build. A corrupt exact hit fails instead of silently
substituting a different binary. Delete that cache entry (and any corrupt retained
artifact with the same key) in GitHub Actions and
rerun the producer, or intentionally bump the `cua-v1` key schema when invalidating
the whole cache. Never edit provenance to make a hit pass. Packaging re-signs a
separate staged copy, preserving cached bytes.

Portable JavaScript, the icon catalog, quality checks and every packaging leg
start after exact-source preflight. Each macOS and Linux packaging runner
restores or builds its exact Cua helper beside its workspace install and
verifies it on that runner while portable JavaScript is still building. Every packaging runner then waits for
the `portable-build` artifact and imports the artifact ID that wait resolved, so
all legs of one attempt package the same portable output. The macOS legs wait
the same way for `mac-icon-catalog`. A rerun
imports the artifact its own `build_portable` uploads, or the earlier one when a
partial rerun did not repeat that job. A helper cache miss affects only its platform.
macOS-only symbol stripping code is included in the macOS Cua key. Packaging
fetches only the release commit, and signing credentials are passed only to the
packaging step. The build-only native and paired benchmark stages retain their
dedicated Cua jobs. The paired benchmark needs full history for its baseline.

Packaging can run while quality and server tests are still in progress. This
can spend native compute on a candidate whose tests later fail. Both GitHub and
npm publication wait directly for the full quality and server test gates and
successful native qualification.

When deploying changes to the cache/provenance logic, run the producer on `main`
after merge and before the next release: the exact fingerprint changes with that
logic, so an unmerged candidate cannot reuse the old producer's artifacts. Native
preparation within its own run still works and can be validated before merge.

Portable outputs require the editor language worker alongside the server entrypoints.
The packaged runtime smoke starts that worker with an isolated TypeScript fixture,
checking a real diagnostic that depends on the packaged standard-library declarations.
Missing workers or stripped declarations block qualification.

Portable outputs are same-run artifacts, never cross-release caches. Import
rejects archive links and unexpected paths before extraction into an isolated
directory, verifies the complete file inventory, source, lockfile and build
settings, then copies only the two allowed output roots. Frozen production
installs, dependency patches and native ABI checks still run on each platform.

The macOS jobs no longer retry the whole artifact command. Diagnose the
failed stage and rerun only its platform. With `--keep-stage` (used by CI), the
logged stage directory (`$RUNNER_TEMP/desktop-stage` on macOS and Linux) retains Apple submission IDs and exact payload hashes
for same-run recovery; it is not uploaded or persisted across runners. A failed
wait does not cancel Apple's processing. With the same credentials in the
environment, resume finalization without re-signing the app:

```bash
node scripts/notarize-mac-app.ts /PATH/TO/STAGE/app/dist/mac-arm64/Synara.app
node scripts/finalize-mac-dmg.ts /PATH/TO/STAGE/app/dist
```

The first command is for an interrupted app notarization stage; DMG finalization
requires an already-created signed DMG. Changed payloads reject saved state;
remove only the matching stale `.app-notary-*` or `.notary-state` entry before
submitting changed bytes. Recovery checks Apple's status and retains signature,
stapling, Gatekeeper and final update-ZIP validation. Startup smoke and release
provenance checks must still pass before publication.

Ticket stapling and validation retry only the observed Apple transport failure:
exit 68 accompanied by `NSURLErrorDomain Code=-1005` (connection lost). The same
command and payload are attempted at most four times, with waits of 5, 15 and
30 seconds. This applies during app/DMG finalization and provenance validation.
Every attempt retains its diagnostics. Exhausted retries, other validation errors,
signals and process-launch errors still fail the job; notarization is not
resubmitted and no signature, Gatekeeper or startup check is skipped. The bounded
backoff follows [Apple's guidance for CloudKit network failures](https://developer.apple.com/documentation/cloudkit/ckerror/code/networkfailure).

### macOS release toolchains

Mac application bundles declare `LSMinimumSystemVersion` 13.0 through electron-builder's
`mac.minimumSystemVersion`. The bundled Cua executable requires macOS 13 (desktop builds
no longer ship the Claude SDK's native CLI; Synara runs the user's installed `claude`);
the application manifest must not advertise Electron's lower deployment target as the
requirement for the complete bundle. This applies to signed, unsigned and local ad-hoc
packages, including DMG and update ZIP payloads.
The generated and retained macOS update feeds use Darwin `22.0.0` for this minimum,
because electron-updater compares `os.release()` rather than the macOS product version.

The [read-only v1.0.1 inspection](https://github.com/Emanuele-web04/synara/actions/runs/38163962883)
found app/Electron metadata at 12.0 and bundled Claude/Cua at 13.0 on both architectures.
The [actual Homebrew audit](https://github.com/Emanuele-web04/synara/actions/runs/38166229495)
rejected a cask requiring 13 because the old app plist still declares 12. This source fix
does not modify signed historical releases. Recheck a newly built and published DMG's
plist and native payload before refreshing the cask; the old audit failure remains
unresolved until a matching release is available. Metadata inspection and macOS 15
startup checks do not establish runtime behavior on macOS 13.

Remote .35 pins cloudflared 2026.10.3 with hashes of the downloaded assets (macOS tarballs, not extracted Mach-O files). The vendor macOS executable declares macOS 15, as the previous pin did. The app's macOS 13 declaration does not qualify the Remote connector on macOS 13–14. Inspect the bundled helper separately; after nested signing its bytes differ from the vendor binary, so retain both download provenance and the final signed artifact proof. Never lower deployment metadata or disable certificate verification to bypass an incompatible helper.

Both native macOS release runners use macOS 15. Native helpers and the pinned
Cua apple-metal bridge build with Xcode 16.4's macOS 15 SDK. The
architecture-independent Icon Composer catalog compiles on macOS 27 with Xcode
27.2, which avoids Apple's AssetRuntime framework crash on macOS 15 without
changing the native SDK. `scripts/mac-icon-catalog.ts` owns the source selection,
`actool` arguments and Xcode pin for every compile.

The default-branch producer in `cua-release-cache.yml` compiles the catalog for
the production source (Stable and Remote) on every run. It
keeps it under an exact key over the source files, `actool` arguments, runner
label, Xcode version and the key/compile code, in the Actions cache and as a
30-day artifact. The key cannot see the macOS 27 image patch level, because the
release computes it on Linux; the producer recompiles each day instead of
trusting an old hit. In a release, `restore_mac_icon` restores that exact key on
Ubuntu from the cache or the trusted producer's artifact, checks the key, source,
recorded Xcode, catalog format and digest, and publishes it as this run's
`mac-icon-catalog`. A corrupt hit fails the release instead of being replaced:
delete that cache entry and the retained artifact with the same key, rerun the
producer, then rerun the failed jobs. Only on a miss does `build_mac_icon`
compile from the release checkout on `xcode-27`. To warm a changed icon before a
tag, dispatch the producer on `main`.

The macOS packaging legs do not `need` either icon job. After Cua provisioning
they wait for this attempt's `mac-icon-catalog` with
`scripts/wait-for-run-artifact.ts` (the portable-build wait's rules, with two
producers): the wait fails as soon as either job ends without success (a
compile skipped after an exact restore is not a failure), fails closed on two
catalogs, and the download imports exactly the artifact ID it resolved. GitHub
and npm publication require exactly one source: a successful restore with a hit
and a skipped compile, or a successful restore with a miss and a successful
compile.

Packaging still downloads only this run's `mac-icon-catalog` artifact.
`SYNARA_MAC_ICON_CATALOG` points packaging at it; a missing file fails the build.
Local builds without that variable compile icons with the selected Xcode on the
local host.

An older `actool` can exit successfully without creating `Assets.car`; that is a
packaging failure, not permission to silently omit the Liquid Glass icon.

### Linux native build dependencies

The release job installs the Cua driver's OpenSSL, X11, XCB, xkbcommon and
Wayland development libraries before provisioning. This matches the build
prerequisites in `cua-linux-check.yml`; it does not qualify Linux Computer Use
as a supported 0.9.0 feature.

### Local DMG appearance validation

On an Apple Silicon Mac, build the DMG and macOS update ZIP in `release/` with:

```bash
SYNARA_DESKTOP_UPDATE_REPOSITORY=Emanuele-web04/synara bun run dist:desktop:dmg:arm64
```

`dist:desktop:dmg:x64` builds the Intel app; on Apple Silicon, add the
`x86_64-apple-darwin` Rust target for Cua, and launching it needs Rosetta 2. The updater repository setting is needed for
ZIP manifest finalization outside GitHub Actions. The build passes
`--publish never` to electron-builder and defaults to unsigned; release signing,
notarization, and updater settings remain controlled by the existing release flow.

The Dmgly layout lives in `scripts/lib/desktop-platform-build-config.ts` and uses
`apps/desktop/resources/dmgly/assets/dmg-background.png`. The packaging script
copies this resources directory into its staging app, keeping the background path
valid there. `scripts/lib/desktop-runtime-resources.ts` excludes the `dmgly`
directory from the runtime resource copy on every platform, so installer artwork
and the reference icon stay out of the installed app and update ZIP. The supplied
642×406 PNG is a 1× background with its text and arrow
already baked in. Do not add duplicate text or arrows. It has no baked label
backgrounds. The exported `app-icon.png` is retained alongside it as a reference;
the app continues to use the existing production ICNS generation pipeline.

Mount the resulting DMG in Finder and check the 642×406 window, 128px icons,
and icon centers at (172, 135) for `Synara.app` and (514, 241) for `Applications`.
Verify both real filename labels remain readable and unclipped. Finder renders
the app icon and Applications link, so their appearance can differ from Dmgly's
preview; Retina displays also scale the supplied 1× background. Local Finder
preferences can override the DMG's saved hidden path/status bars, reducing the
visible background and requiring scrolling to reveal the Applications label.

## 2) Apple signing + notarization setup (macOS)

Required secrets used by the workflow:

- `CSC_LINK`
- `CSC_KEY_PASSWORD`
- `APPLE_API_KEY`
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`
- `APPLE_TEAM_ID`

Checklist:

1. Apple Developer account access:
   - Team has rights to create Developer ID certificates.
2. Create `Developer ID Application` certificate.
3. Export certificate + private key as `.p12` from Keychain.
4. Base64-encode the `.p12` and store as `CSC_LINK`.
5. Store the `.p12` export password as `CSC_KEY_PASSWORD`.
6. In App Store Connect, create an API key (Team key).
7. Add API key values:
   - `APPLE_API_KEY`: contents of the downloaded `.p8`
   - `APPLE_API_KEY_ID`: Key ID
   - `APPLE_API_ISSUER`: Issuer ID
   - `APPLE_TEAM_ID`: Developer Team ID embedded in the signed application
8. Re-run a tag release and confirm macOS artifacts are signed/notarized.

Notes:

- `APPLE_API_KEY` is stored as raw key text in secrets.
- The workflow writes it to a temporary `AuthKey_<id>.p8` file at runtime.

## 3) Azure Trusted Signing setup (Windows)

The current Windows release policy publishes x64 installers unsigned under an
explicit version-scoped exception. Before pushing the release tag, set the
repository Actions variable `SYNARA_ALLOW_UNSIGNED_WINDOWS_RELEASE` to the exact
version without the `v` prefix (for example, `0.8.4`). The workflow checks equality
with the resolved release version before packaging; do not use a permanent broad
opt-out. Packaging, source provenance, startup smoke, and artifact upload must
still pass. Missing Azure credentials are expected for this unsigned path.

Before startup smoke and artifact upload, the Windows job scans each final
installer with Microsoft Defender. The guard enables protection and removes
the hosted image's exclusions inside that disposable runner, updates security
intelligence, verifies the actual file is not excluded, and requires an explicit
clean scan plus unchanged installer bytes. The configured signature source gets
at most three attempts; exhausted errors or definitions older than 24 hours
require a successful update from Microsoft's direct MMPC source, also bounded
to three attempts. Failed default updates reach MMPC before any intermediate
state/readiness RPC, because the same platform transition can make reads fail.
Between failed MMPC attempts, bounded service/engine readiness recovery may
restart a stopped WinDefend before retrying; this does not delay the first direct
fallback. The readiness gate also runs after a successful update. Each call allows
at most 120 seconds and all calls share 240 seconds of readiness time; time spent
outside readiness checks does not consume that budget. The existing ten-minute
qualification timeout remains a final fail-closed bound on slower vendor calls.
Every failed attempt is preserved. No scan may proceed on a reported fresh state
without a successful update call. Full error records and independent final
evidence captures preserve the original failure; incomplete evidence also blocks
publication.
An older local timestamp then requires the installed version to match the latest
version fetched from Microsoft's security intelligence page; unavailable or
ambiguous vendor data fails closed. Missing signatures or Defender's own
out-of-date status also block the scan. Detection, remediation, stale
intelligence, a missing file, or a scan error blocks publication. Scan evidence
is retained as `windows-defender-x64`, including on failure. Final evidence is
captured independently so one failing status read does not mask the original
scan/update error or suppress the remaining captures.

For this disposable GitHub-hosted public-release qualification only, the guard
also enables cloud protection (`MAPSReporting=2`), automatic safe sample submission
(`SubmitSamplesConsent=1`), and block at first sight. Safe samples may be sent to
Microsoft; this does not authorize changing a user's machine or submitting private
artifacts. These preferences must remain enabled before and after scanning, and
`MpCmdRun -ValidateMapsConnection` must succeed before scanning; its output and
exit code are retained. Configured cloud protection alone does not prove MAPS
connectivity. See Microsoft's [block-at-first-sight guidance](https://learn.microsoft.com/en-us/defender-endpoint/configure-block-at-first-sight-microsoft-defender-antivirus)
and [network validation guidance](https://learn.microsoft.com/en-us/defender-endpoint/configure-network-connections-microsoft-defender-antivirus).

Run `pwsh -NoProfile -NonInteractive -File scripts/verify-windows-defender.test.ps1`
for mocked guard contracts, including cloud-policy failure, failed MAPS, bounded
update/fallback, unready service/engine, changed bytes, detections and incomplete
evidence. These contracts do not qualify real Defender or a particular installer.
Changes to the guard also run `Windows Defender Prerequisites` on a disposable
Windows runner: the real guard scans a copied, Microsoft-signed system probe that
is never executed, retaining its hash and live service/signature/MAPS evidence.
The public system binary is not uploaded as evidence. That probe qualifies only
the prerequisites and cannot qualify Synara's installer or its browser reputation.
Each final release artifact still requires its own live scan. This server scan
does not replace Windows 11 browser-download qualification, prove that the cloud
classified a particular installer, or establish that an antivirus download block
has been fixed.

Windows builds omit the optional native cookie reader for external browser
profiles. Packaged startup inspects both the extracted resources and the ASAR
file inventory for the reader before launching the application. Windows users
can sign in directly in the integrated browser and access Saved logins.

Signing, provenance, and startup smoke alone do not establish Microsoft Defender
acceptance. For a reported antivirus block, collect the exact artifact hash,
engine/definition versions, and detected component before changing packaging;
see [Windows Defender investigation and qualification](windows-defender-1376.md).

Without the matching exception, published Windows installers must be signed with
Azure Trusted Signing, and the workflow fails closed when a required signing
value is absent. A requested signed release requires all of the following secrets:

- `AZURE_TENANT_ID`
- `AZURE_CLIENT_ID`
- `AZURE_CLIENT_SECRET`
- `AZURE_TRUSTED_SIGNING_ENDPOINT`
- `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`
- `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`
- `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`
- `AZURE_TRUSTED_SIGNING_SUBJECT_DN`

Signing checklist:

1. Create Azure Trusted Signing account and certificate profile.
2. Record ATS values:
   - Endpoint
   - Account name
   - Certificate profile name
   - Publisher name
   - Full certificate subject distinguished name
3. Create/choose an Entra app registration (service principal).
4. Grant service principal permissions required by Trusted Signing.
5. Create a client secret for the service principal.
6. Add Azure secrets listed above in GitHub Actions secrets.
7. Re-run a build-only workflow and confirm the Windows installer is signed.

For a signed release, run a build-only workflow and verify the generated
installer's Authenticode identity matches both the configured publisher name and
full subject distinguished name.

## 4) Ongoing release checklist

1. Inspect the checkout and current `main` CI results; preserve unrelated work.
   Select the release source before checks.
2. Finalize the version with `node scripts/update-release-package-versions.ts X.Y.Z`,
   then finish the changelog, in-app notes and documentation. Confirm the four
   release package versions and `bun.lock` match. Prepare website copy in parallel.
3. Use the Node and Bun versions in `.mise.toml`, with frozen dependencies. On
   the finished candidate, run the required local `bun run fmt:check`,
   `bun run lint`, `bun run typecheck`, `bun run release:smoke`, and affected
   Vitest tests. Include `bun run windows-runtime:check`, `bun run migrations:check`
   and relevant browser/native checks when their boundaries change.
   Migration history is checked for the family selected by matching server and
   desktop package versions: Stable checks its own history, which still includes
   the retired Beta tags; Remote checks its own releases because its data home and
   updater are isolated. Legacy shared tags remain protected. An unknown or mismatched package version fails the check.
   The single tag workflow supplies the final full workspace test suite through
   `quality`, `web_tests` and all three `server_tests` shards, and the desktop build through
   `build_portable` and the native platform jobs. Do not require an additional
   local full `bun run test` or `bun run build` solely as a release prerequisite.
   Keep these CI results pending until the exact candidate SHA passes; a previous
   `main` commit, another release SHA or focused rerun is not equivalent proof.
   Full local tests/builds remain useful for diagnosis, unavailable CI or an
   explicitly requested local check. When marketing or its build inputs change,
   verify `bun run build:marketing` separately unless equivalent successful CI
   proof exists for that exact candidate; it is not part of the desktop payload.
   Retain commands, candidate SHA and results; do not restart completed checks
   merely to resume the release conversation. Packaging can overlap these CI
   checks; a failed quality gate or server shard blocks both GitHub and npm
   publication through their direct dependencies.
4. Run `node scripts/resolve-release-update-policy.ts X.Y.Z` and confirm the lane,
   `make_latest`, and `mirror_to_stable_channel` values. Before any publication
   trigger, configure the exact Windows unsigned exception or verify the requested
   signing setup. Diagnose a known signing, Defender or runner failure before
   starting another complete release run.
5. Commit the candidate, record its full SHA, and create `vX.Y.Z` on that commit.
   Push the branch when appropriate, then push the tag **once**. Do not add a
   disposable full build-only run or a second publication dispatch. The tag
   workflow validates the exact candidate and builds the installers.
6. Record the workflow run ID, attempt, completed gates, artifact identities and
   next action in the release's local checkpoint. Keep progress bookkeeping
   outside tracked release inputs. Monitor the existing run through preflight,
   quality gates, server shards, packaging, verification and publication; use the
   recovery procedure below when a stage fails.
7. Confirm the versioned release is public with all expected installers, manifests
   and provenance. Stable must be GitHub Latest and carry all four `latest`
   manifests, including `latest-linux-arm64.yml`, plus byte-identical `synara`
   aliases; Remote must remain a prerelease
   with its own feed. Verify the historical compatibility release is unchanged.
8. Verify public downloads and the authorized website deployment. Report packaged
   startup proof separately from manual installation, installed-app updates and
   live-provider behavior; do not claim checks that were not performed.

### Resume a failed release

- Read the failed job's error before changing source or starting another run.
  Preserve the version, tag, source SHA and existing successful results when the
  failure is transient or limited to runner state.
- For an unchanged candidate, resume the original workflow with
  `gh run rerun RUN_ID --failed`. This retains successful jobs. If GitHub refuses
  a rerun while the workflow is active, let the other jobs finish; do not cancel
  their work and dispatch a second full run.
- Build and qualification share one native job and runner. A successful first
  attempt uploads only the qualified `desktop-*` artifact, without retaining a
  separate candidate. If Defender, startup or a later step fails after provenance
  was validated, the failure handler rechecks file integrity and signing policy
  before uploading `candidate-desktop-PLATFORM-ARCH` for 30 days. A failed
  integrity check must not preserve the candidate as reusable.
- On a retry of the same run and source SHA, the native job looks for that
  retained candidate and verifies its source, version, lockfile, flavor, file
  inventory/digests and signing policy before skipping packaging. Qualification
  runs again; successful platforms remain complete. This is same-run recovery,
  not cross-run promotion or a cache of signing credentials.
- A corrupt candidate or an artifact API error fails closed; neither is treated
  as a cache miss. An absent or expired candidate requires packaging again.
  Crashes or cancellations that prevent the failure handler from uploading a
  validated checkpoint cannot resume from that runner's local files. Signing or
  Apple notarization failures before validated provenance also require packaging
  again. The local `--keep-stage` recovery described above does not persist Apple
  wait state onto a replacement runner.
- A source correction changes the candidate. Run the checks affected by that
  correction, commit it and follow the unpublished-tag correction policy before
  triggering its publication. Artifacts and test results from a different SHA
  are not automatically reusable; never rewrite provenance to claim otherwise.
- Do not move a tag that already produced a public release without explicit
  authorization. For a correction to an unpublished tag, first verify its remote
  target and release status, then use a guarded push and record the old/new SHAs.
- A failed full suite remains a failed full suite even when focused reruns pass.
  Record both outcomes; do not repeat unrelated passed stages to conceal or
  replace the original result.

## 5) Troubleshooting

- macOS build unsigned when expected signed:
  - Check all Apple secrets are populated and non-empty.
- Published Windows build rejected before packaging:
  - For the unsigned release policy, check that `SYNARA_ALLOW_UNSIGNED_WINDOWS_RELEASE` matches the exact version without `v`.
  - For a signed release, check all eight Azure ATS, identity, and auth secrets are populated and non-empty.
- Build fails with signing error:
  - Re-check certificate/profile names and tenant/client credentials.
