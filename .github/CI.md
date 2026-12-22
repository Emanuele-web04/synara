# CI and release pipeline

How pull request CI and desktop releases run today, which caches they use and
which numbers still guide changes. Experiment history and rejected candidates
are in git history.

## Pull request CI (`ci.yml`)

The required check, **Format, Lint, Typecheck, Test, Browser Test, Build**, only
aggregates: it fails unless every lane succeeded and all lanes reported the same
docs-only decision. No lane waits on another. Each heavy lane runs
`.github/scripts/detect-code-changes.mjs` after checkout and skips its work on a
docs-only change (Markdown/MDX, root `docs/`, marketing content, images under
`.github/`). Each job compares the checked-out commit with its first parent.
The merge parents must match the PR's base and head. A push must match its
before and after commits. Missing history, a mismatched parent, a forced or
first push, a Git error, an empty diff and every merge group run every lane.
This removes up to 17 independent change-list API requests per run. Enabling
the merge queue on GitHub is a separate repository setting.

| Job                               | Work                                                                                                               | Scope     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------- |
| Static Checks (fast)              | CI contract tests, then a `parallel` group: identity, Windows boundary, i18n coverage, format, lint, release smoke | `static`  |
| Static Checks (typecheck)         | Typecheck and Effect diagnostics beside the released migration lineage check (blobless clone with tags)            | `full`    |
| Unit Tests (core)                 | contracts, shared, scripts, desktop, analytics, plus the chat hot-path compiler guard (two workers)                | `full`    |
| Unit Tests (web)                  | `web` and `web-local-time` projects (`vitest.unit.ci.config.ts`)                                                   | `web`     |
| Unit Tests (server 1/3, 2/3, 3/3) | `@synara/cli` in three shards; 1/3 also runs the Linux PTY smoke                                                   | `server`  |
| Browser Tests (9 jobs)            | Two Vitest Browser processes per job, see below                                                                    | `web`     |
| Desktop Build                     | Desktop build, Electron lifecycle and composer-focus smokes, analytics, bundle size, preload, server perf budgets  | `server`  |
| Windows Process Regression        | Native PTY, process, filesystem, shutdown and recovery tests, grouped per package                                  | `runtime` |

One run holds 18 runners against the account's 20 concurrent jobs, so
overlapping runs queue; every runner-second a lane gives back shortens that
queue.

- **Server shards** use Vitest's native hashing with the file placements in
  `apps/server/vitest.shards.ts`. Each shard uses one worker per core. PR CI
  builds an Effect and contracts bundle for each shard, including the Node
  platform bindings and imports from the renderer transport tests. The guard
  rejects loading a second copy from source. The release suite still exercises
  direct source imports. Both use the same test files and worker isolation.
- **Web Unit** runs `inbox.logic.test.ts` (it changes `process.env.TZ`) in a
  fork and the rest in threads, and loads Effect and `@synara/contracts` from an
  optimizer bundle rebuilt every run (`vitest.unit-deps.ts`;
  `force: true` because the optimizer hash ignores linked workspace source).
  Local: 36–39 s → 27–29 s.
- **Browser**: every job runs two Chromium processes with their own port and
  Vite cache and a shared compiler cache. `chat-follow` runs slices 1/2 and 2/2,
  `chat-projects` and `chat-workflows` slices 1/3 and 2/3, `chat-mixed` both
  3/3 slices, and `components 1/5`–`5/5` component file shards 1/10–10/10, two
  per job. Slices assign each test by full name length modulo a bucket count.
  Every bucket has one owner, including for new tests. The follow, projects
  and workflows groups use 4, 3 and 9 buckets respectively. `[geometry:linux]`
  cases run only in nightly geometry. Stable lanes install the
  headless shell only (0.65 s against 16.86 s for `--with-deps`).
  `scripts/browser-ci-partitions.test.ts` checks every case and file has
  exactly one owner.
- **Desktop Build** runs the build in the background and, meanwhile and in
  sequence, the checks that never read its output: lifecycle smoke (49 s),
  composer-focus e2e (23 s) and the analytics build (2 s). Bundle size, preload
  and server performance budgets wait for the build; the performance budgets
  run last, alone.

### Browser shard balance

Across five December 11 PRs (runs 48864735582 through 48871719331), the
sum of per-case median test times for the three workflow slices was
70 / 94 / 63 s. Mapping nine length buckets to those same three processes
models 80 / 75 / 73 s. Four buckets split follow into 73 / 70 s instead of
64 / 79 s. These estimates exclude import and setup. Projects keeps its
existing split.

Component shard 9 had 61 s of tests, including 44 s in EventRouter alone.
CanvasDockPane, contextMenuFallback and ApprovalCard move to 7, 2 and 8,
each with 37–39 s of tests before the move. The other eight pins stay in
place. `browser-ci-partitions.test.ts` checks ownership for every file and
every ChatView remainder. Recheck the distribution when any lane drifts
about 20 s from its peers.

## Job budgets

Every lane starts a clock after checkout (a clone can stall on GitHub's side)
and ends with `.github/scripts/job-budget.mjs`. Only a job that passed everything
else reaches it, so a budget failure means "green but too slow";
`timeout-minutes` only catches hangs. A lane that missed its `node_modules`
archive is marked `CI_COLD_CACHE` and reports without failing. Budgets are the
larger of 1.25 × p95 and 1.1 × the slowest job, rounded up to 15 s. Lower one
in the change that makes its job faster; raise one only with a fresh
`ci-audit.mjs` measurement.

| Job                              | Budget (s) |
| -------------------------------- | ---------: |
| Static Checks (fast)             |         75 |
| Static Checks (typecheck)        |        135 |
| Unit Tests (core, web)           |        240 |
| Unit Tests (server, each)        |        210 |
| Browser (chat-follow)            |        285 |
| Browser (chat-projects)          |        315 |
| Browser (chat-workflows, -mixed) |        405 |
| Browser (components, each)       |        330 |
| Desktop Build                    |        285 |
| Windows Process Regression       |        195 |

## Install scopes

`./.github/actions/setup-workspace` installs with `--frozen-lockfile` and
`--concurrent-scripts=1` (several `prepare` hooks patch one TypeScript install);
lifecycle scripts and patches also run on cache hits. Scopes: `full` (whole
workspace), `static` (root and `@synara/scripts`; root-only cannot run release
smoke), `runtime` (all but marketing), `web` (root and `@synara/web`), `server`
(root, `@synara/cli`, `@synara/desktop`, `@synara/analytics`). The install
fingerprint covers the Node ABI, Bun configuration, manifests, resolutions and
patches; a release version bump keeps it. Windows keeps the Bun cache under
`RUNNER_TEMP`, on the checkout's volume, so Bun hardlinks instead of copying.

## December 11 cache audit

The repository has a 10 GB Actions cache quota and evicts least recently used
entries on every save over it. On December 10 it held 10.70 GB, 6.41 GB of it
pull-request `node_modules` copies only that pull request could read, and
main's transform archives were evicted while pull requests still used them.
Since then only `main` writes the large archives:

| Cache                         | Key                            | Saved by (always after a miss)                                         |
| ----------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| `node_modules` per scope, OS  | Install fingerprint            | Push to `main`; one owner per key: Typecheck, Web Unit, server 1/3     |
| Electron runtime (127 MB)     | `electron` line of `bun.lock`  | Push to `main` (Desktop Build)                                         |
| Chromium shell (108 MB)       | `bun.lock`                     | `chat-follow` on a push to `main`                                      |
| Turbo outputs                 | Per commit, restored by prefix | Push to `main`, pruned to that build's tasks (`prune-turbo-cache.mjs`) |
| Compiler transforms, per lane | Compiler fingerprint           | See [Pull request transform deltas](#pull-request-transform-deltas)    |
| Release Cua, icon, AppSnap    | Exact build key                | `cua-release-cache.yml` on `main`                                      |

Every consumer restores. A pull request that changes install inputs installs
fresh on each run; a missed Electron download costs about 1.7 s and a missed
Chromium shell 2–3 s per job, so neither is keyed more finely.
`pr-cache-cleanup.yml` deletes a closed pull request's `refs/pull/<n>/merge`
caches; it runs on `pull_request_target` with only `actions: write`, no
checkout, and passes the number through the environment.
`ci-contracts.test.mjs` fails when a writer lacks the `main` condition, another
workflow sets `save-modules`, or the cleanup gains a checkout, permission or
trigger.

### Pull request transform deltas

`apps/web/scripts/transform-cache.ts` stores React Compiler output per module,
keyed by source, id, Vite environment, module type and a salt over the
dependency graph, Node version, compiler plugin, cache code, patches and Babel
environment (workspace release versions excluded). The nine browser lanes, the
Core guard (`unit-core-compiler`) and the Desktop production build
(`desktop-production`) each own one archive.

- Setup restores main's newest archive for the lane and, on a pull request, its
  newest delta (`<lane>-pr-<fingerprint>-<run>-<attempt>`), and removes `.lock`
  and `.tmp` leftovers of interrupted processes.
- The lane ends with `./.github/actions/save-web-transform-cache` before the
  budget step, so only a passing lane that compiled something saves: `main` the
  whole cache, a pull request its previous delta plus what it compiled.
- Paired processes coordinate per entry with an `owner` file (pid, host); a
  waiter takes over when the owner exited, capped at 5 minutes.

| Lane (median)  | Recompiling (s) | Warm (s) |
| -------------- | --------------: | -------: |
| chat-follow    |             221 |      151 |
| chat-projects  |             244 |      124 |
| chat-mixed     |             245 |      118 |
| components 5/5 |             228 |      143 |
| Core (guard)   |             113 |       70 |

Setup logs `Restored compiler cache entries: N from main, M in total`.

### ChatView and Sidebar pre-compile

A lane whose archive lacks the current `ChatView.tsx` or `Sidebar.tsx` (any
push that edits them) used to compile them inside a test process after the
Chromium install and Vite startup. `apps/web/scripts/prewarm-transform-cache.ts`
runs as a background step from setup to the transform cache save. Node
computes each key as the lane's Vitest will and holds the entry's claim, so a
test process waits for the entry instead of compiling. Bun compiles; nothing it
compiled is published unless its entry for `BranchToolbar.tsx` is
byte-identical to Node's. Only a module the lane's archive held an older
compile of is pre-compiled. A killed child or parent leaves the module to the
tests, which compile it as before.

Mac, one ChatView case, every other module cached, ranges over repeated runs:

| Run                                 | Wall (s) | ChatView in the test  |
| ----------------------------------- | -------: | --------------------- |
| Test compiles both                  |    47–51 | compiled in 33–36 s   |
| Pre-compile started beside the test |    15–21 | waited 7–11 s, reused |
| Pre-compile finished first          |      6–7 | reused                |
| Bun child or parent killed at 5 s   |    48–69 | compiled (as before)  |

Bun took 13.5 s against Node's 35.1 s for the canary and both modules, with
byte-identical entries; peak 6.7 GB with its heap sized for 3 GB (16 GB
without), Node 3.9 GB. Unmeasured on hosted Linux, where the test compile took
60–80 s, including memory beside two Vitest processes and Chromium. Logs show
`[prewarm] …: published` and `[transform-cache] …: waited N s for another
process; reused its entry`.

### Hot-path compiler event cache

`apps/web/src/test/compilerEventCache.ts` replays the Core guard's compiler
events for unchanged modules, keyed by the transform fingerprint, harness files,
installed `babel-plugin-react-compiler` and `@babel/core`, `BABEL_ENV`/`NODE_ENV`
and the module's path and source. A recorded bailout fails again. Local runs
without `SYNARA_WEB_TRANSFORM_CACHE_DIR` always compile. Mac mini: 22.6 s cold,
0.66 s warm; `ChatView.tsx` alone is about 27 s of a cold guard.

## Other workflows

| Workflow                       | Trigger                                    | Purpose                                                        |
| ------------------------------ | ------------------------------------------ | -------------------------------------------------------------- |
| `ci-nightly.yml`               | Daily                                      | Linux geometry quarantine with `--with-deps` Chromium          |
| `cua-native-check.yml`         | PRs touching the Cua driver                | macOS native Cua compilation                                   |
| `cua-linux-check.yml`          | PRs touching Linux Cua paths               | Linux host, native driver and X11 browser smoke                |
| `cua-release-cache.yml`        | Cua/icon inputs on `main`, daily, dispatch | Pre-warms release Cua for every leg and the icon catalog       |
| `editor-integration-check.yml` | PRs touching editor paths                  | Native editor acceptance on macOS; installs fresh, never saves |
| `device-helper-matrix.yml`     | Weekly, dispatch                           | Xcode drift tripwire for the device helper                     |
| `pr-cache-cleanup.yml`         | Pull request closed                        | Deletes that pull request's caches                             |

## Release pipeline (`release.yml`)

A pushed `v*.*.*` tag publishes. A dispatch takes `version`, `publish_release`
(default false) and `platform` (`all` or one leg); publication requires `all`.
Build-only runs use their own concurrency group. Preflight resolves the release
policy (rejects `-beta.N`, picks Stable or Remote), verifies the exact source
commit and emits the scope: `mac_matrix`, `non_mac_matrix`, `package_mac`,
`package_non_mac`, `build_server` (Stable with all platforms only).

| Job                                         | Starts after     | Notes                                                                                    |
| ------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `quality`                                   | preflight        | Identity, lint, typecheck, every package's tests except web and server                   |
| `web_tests`                                 | preflight        | Own runner: beside the others it took 237 s (110 s alone) and broke Vitest's 5 s timeout |
| `server_tests` (3 shards)                   | preflight        | Same shards as PR CI                                                                     |
| `build_portable`                            | preflight        | Portable JavaScript once, with provenance                                                |
| `restore_mac_icon`, `build_mac_icon`        | preflight        | Linux exact restore; `xcode-27` compile only on a miss                                   |
| `build_mac`, `build`                        | preflight        | `release-platform.yml`, one job per leg                                                  |
| `build_server_tarball`, `build_ssh_runtime` | portable         | Stable only; Linux runtimes here, darwin in the macOS legs                               |
| `release`, `publish_cli`                    | all of the above | Every result checked explicitly behind `!cancelled()`                                    |

Packaging does not wait for the test gates. Publication requires `quality`,
`web_tests`, every server shard, `build_portable`, every leg and exactly one
icon source: a restore hit with the compile skipped, or a miss and a successful
compile.

### Portable build and icon waits

Packaging legs check out one commit, install and provision while
`build_portable` and the icon jobs run, then wait in-job with
`scripts/wait-for-run-artifact.ts` for this attempt's `portable-build` (and, on
macOS, `mac-icon-catalog`) and download the resolved artifact ID, so all legs
import the same upload. On a first attempt one artifact is imported and two
fail closed; a failed producer fails the wait, a skipped icon producer does not
while the other can upload. A rerun imports an artifact created after it
started, or the newest earlier one when every producer was carried over
successfully. Deadlines: 25 minutes (portable), 40 (icon).

### Cua provisioning

macOS and Linux legs run `./.github/actions/provision-cua` in the background
beside the install; `Wait for Cua provisioning` joins it before the desktop
stage. It restores the exact key from the cache, else from the producer's
retained artifact, else compiles pinned source; a corrupt exact hit fails. The
key covers the macOS major version, Xcode, SDK, compilers and Rust, so it is
computed on the leg's own runner. A cold Intel compile took 987 s of a 1,584 s
leg: after changing Cua inputs, let the producer finish on `main` before
tagging.

### Desktop stage prepared during the waits

`build-desktop-artifact.ts --prepare-only --stage-dir DIR` stages resources,
Cua, the macOS native helpers, cloudflared and the production install (no
portable output, icon or signing input), runs in the background after Cua, and
is joined directly before `Build desktop artifact`, which continues from the
stage. On the Intel leg these stages took about 117 s. Windows uses the same split and keeps
Bun's store on the runner temp volume shared with the checkout and stage.
In [run 48770029769](https://github.com/Emanuele-web04/synara/actions/runs/48770029769)
the Windows leg spent 147 s waiting for portable outputs, then 49 s installing
production dependencies. The split lets those operations overlap. Compiling the AppSnap Swift helper beside the install instead was tried
and removed: on the Intel runner it took 184 s there against 59 s in the
prepare phase and moved the start of packaging by 8 s. The [December 11 rehearsal](https://github.com/Emanuele-web04/synara/actions/runs/48873067482)
spent 70 s compiling that helper on Intel. The default-branch Cua producer
now prepares it for each Mac architecture. Only an exact, verified cache hit
replaces that compile. A miss keeps the serial build inside the stage.

### Startup smoke in the packaging job

Every leg packages on a runner of its own architecture
(`release-build-scope.test.ts`), then signs, notarizes, records provenance, runs
Defender on Windows, smokes packaged startup and only then uploads
`desktop-<platform>-<arch>`, which the publisher downloads
alongside its tool setup and server assets. It joins that download before
processing updater manifests. A failure after
provenance keeps a verified `candidate-desktop-*` checkpoint for a same-run
retry. A cross-built x64 app would need a separate Intel job again (Rosetta
startup took 135–180 s).

### SSH runtimes

With `build_server`, the Linux and darwin-x64 runtimes come from
`build_ssh_runtime` and darwin-arm64 from its packaging leg, saving one macOS
runner allocation. The Intel leg decides the release time: with the runtime
built inside it (311 s), `Build desktop artifact` took 404 s against 330 s. The
arm64 step packs the tarball from the leg's verified portable outputs, holds
until the app's notarization submission (or the end of packaging, at most 30
minutes) and uploads `ssh-runtime-darwin-arm64`. `release` checks all four
tarballs against their `.sha256`.

### Release caches and timings

`cua-release-cache.yml` saves exact keys for every Cua leg and the icon catalog
from `main` only and retains each verified output as a 30-day artifact outside
the cache quota. Tags read only `main`'s cache, and on a miss accept only a
retained artifact from a successful producer run on `main` here. The icon cache
path is workspace-relative because the cache version hashes the literal path.

| Measurement                                     | Value                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| Published tags `v1.6.3`–`v2.0.0`, workflow time | 23 min median                                                    |
| Top rerun cause                                 | 7 of 18 failed attempts: macOS job without a runner after ~900 s |
| Intel leg, warm caches                          | ~600 s (install 76 s, `Build desktop artifact` 444 s)            |
| macOS signing with `.pak` files unsigned        | 20.6 s x64, 28.4 s arm64 (was 164.7 / 73.1 s)                    |
| Notary archive, `--zlibCompressionLevel 1`      | 12.7 s (was 37–40 s)                                             |
| DMG notarization and update ZIP, overlapped     | 144–178 s (serial 186–234 s)                                     |

Fewer macOS runner allocations per release remain the largest lever.

## Measuring and verifying changes

`node .github/scripts/ci-audit.mjs` splits recent `ci.yml` runs into blocked,
waiting, setup and running per job (`--runs=N`, `--steps`, `--json`); run it
before and after a change. Last audit (150 runs to December 10): 589 s p50 and
2,946 s p95 per pull request, 3,158 runner-seconds per run, with queueing
dominating the tail.

After editing CI run `bun run fmt:check`, `bun run lint`, `bun run typecheck`,
`node --test .github/scripts/ci-contracts.test.mjs`, `bun run release:smoke`,
the partition and scope tests (`scripts/server-ci-shards.test.ts`,
`scripts/browser-ci-partitions.test.ts`,
`scripts/lib/release-build-scope.test.ts`) and `actionlint`.
