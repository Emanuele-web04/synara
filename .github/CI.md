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
`.github/`). An API error, a possibly truncated file list, a forced or first push
and any other event run every lane.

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

- **Server shards** keep Vitest's native file hashing and move
  `ProviderCommandReactor.test.ts` and `accountLiveActivityReporter.test.ts`
  from shard 3 to 2 (`apps/server/vitest.shards.ts`; native medians were
  400 / 207 / 559 s, slowest 388 s after the move). They use
  `os.availableParallelism()` workers with one worker per file, so a shard is
  bounded by its slowest file (`ProviderCommandReactor`, 150–167 s serially).
- **Web Unit** runs `inbox.logic.test.ts` (it changes `process.env.TZ`) in a
  fork and the rest in threads, and loads Effect and `@synara/contracts` from an
  optimizer bundle rebuilt every run (`apps/web/scripts/unit-test-deps.ts`;
  `force: true` because the optimizer hash ignores linked workspace source).
  Local: 36–39 s → 27–29 s.
- **Browser**: every job runs two Chromium processes with their own port and
  Vite cache and a shared compiler cache. `chat-follow` runs slices 1/2 and 2/2,
  `chat-projects` and `chat-workflows` slices 1/3 and 2/3, `chat-mixed` both
  3/3 slices, and `components 1/5`–`5/5` component file shards 1/10–10/10, two
  per job. Slices split by test name length modulo the slice count, so they are
  complete and disjoint and a new case needs no keyword. `[geometry:linux]`
  cases run only in nightly geometry. Stable lanes install the
  headless shell only (0.65 s against 16.86 s for `--with-deps`).
  `scripts/browser-ci-partitions.test.ts` checks every case and file has
  exactly one owner.
- **Desktop Build** runs the build in the background and, meanwhile and in
  sequence, the checks that never read its output: lifecycle smoke (49 s),
  composer-focus e2e (23 s) and the analytics build (2 s). Bundle size, preload
  and server performance budgets wait for the build; the performance budgets
  run last, alone.

### Component shard pins

Native hashing put `EventRouter.browser.tsx` (about 40 s of tests) on shard 9
beside the lightest shard, 10. Eight files leave their native shard
(`apps/web/vitest.browser.ci.config.ts`), chosen with per-file times from 11
warm runs; a process's first file also carries about 11.2 s of startup, which
stays with its shard. Modelled slowest component lane: 114.0 s with four pins,
107.6 s with eight. A warm `Browser test (components k/10)` step should take
90–100 s; re-derive the pins from fresh per-file times when one component job
drifts about 20 s from the others. `browser-ci-partitions.test.ts` fails if a
pin moves or another file leaves its native shard.

## Job budgets

Every execution lane records its start right after checkout and ends with
`.github/scripts/job-budget.mjs`, which fails the job when it took longer than
its budget. Only a job that passed everything else reaches that step, so a
budget failure always means "green but too slow". `timeout-minutes` sits one to
four minutes above the budget and only catches a hang.

The initial budgets use 58 runs from November 18–21 before the browser
lanes were redistributed (successful jobs): the larger of 1.25 × p95 and 1.1 × the slowest
observed job, rounded up to 15 s. They hold today's speed; they are not the
targets. Lower a budget in the same change that makes its job faster. Raise one
only with a new measurement from `ci-audit.mjs`.

```text
Job                           p50   p95   max   Budget   Target
Static Checks (fast)           42    50    58       75
Static Checks (typecheck)      88    99   106      135
Unit Tests (core)             148   182   193      240       35
Unit Tests (web)              147   184   191      240       35
Unit Tests (server, each)     134   164   174      210       35
Browser (chat-follow)         135   226   253      315       35
Browser (chat-projects)       175   250   267      315       35
Browser (chat-workflows)      174   258   356      405       35
Browser (components, each)    178   261   288      330       35
Desktop Build                 120   196   254      330       35
Windows Process Regression    104   150   171      195       35
```

A 40-run `ci-audit.mjs` measurement on December 10, 2026 put chat-follow at p95 total 286 s (observed budget failure at 288 s) and Desktop Build at p95 total 292 s (observed budget failures at 290 s and 307 s), so those two ceilings moved to 315 s and 330 s.

The nine-lane browser matrix keeps the ceilings for the matching lanes.
The mixed lane inherits the workflow ceiling because it runs workflow and
project slices, and all five component lanes share the component ceiling.
Seven successful runs with the nine-lane matrix, including
[main after #2252](https://github.com/Emanuele-web04/synara/actions/runs/44955553345),
had post-checkout maxima of 133 s for follow, 111 s for projects, 134 s for
workflows, 263 s for mixed and 207 s across the component lanes.

The clock starts after checkout because a clone can stall on GitHub's side: 2 of
2,314 checkout steps in the November 17–21 window took 45 s or more, and one in
this change's own [first run](https://github.com/Emanuele-web04/synara/actions/runs/44937536474)
took 161 s with 119 s of tests behind it. The job timeout still bounds a stalled
clone.

A lane that misses its exact `node_modules` archive (a lockfile or install-input
change) reinstalls from scratch. Setup marks that run `CI_COLD_CACHE`, and the
budget step reports the time without failing: the run measures the install, not
the lane. A missing clock or budget value fails the job.

After workspace setup and CI contract validation, `static-fast` uses GitHub
Actions' native `parallel` group for identity, Windows boundary, formatting,
lint and release smoke. These checks read the installed workspace; release
smoke writes only to its own temporary fixture directory. Each check retains
separate step logs, and the group waits for all checks and fails the lane if any
check fails. Installation stays sequential, including the shared lifecycle
patches. This overlaps work on one runner; it does not add runner capacity or
establish an overall CI speedup without hosted measurements. See the
[workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsparallel).

Static Checks scans localization sources once with `i18n:coverage`. The
combined report includes the catalog errors and UI literals from the former
two commands. Catalog errors still fail the check. The Mac mini scan took
0.80 s, down from 1.77 s for the two calls, with identical findings on the
measured checkout.

PR Size builds its label definitions and updates the PR in one runner job.
The existing per-PR concurrency group now covers all three steps. This
removes two runner allocations per invocation while preserving the label
definitions, line-count rules and manual rollout. On the last draft run,
the two setup jobs each held a runner for 4 s.
[PR Size run](https://github.com/Emanuele-web04/synara/actions/runs/44314109435)

The Linux PTY dependency smoke runs once, on the first server shard; the Windows
PTY smoke remains a separate native check. The desktop lifecycle smoke exercises
the real Electron browser integration. The synthetic Energy Cloud A/B benchmark
runs only through its dedicated workflow, not on every PR build: it measures
copied baseline/candidate algorithms and adds no application regression assertion.
This removes twelve ten-second measurement waits from the blocking build lane.

Typecheck also owns the released migration lineage check. It uses a full
blobless checkout with release tags, and both checks share the same Node
setup. The lineage command still fails on missing tags or a changed
released migration. The required gate waits for both checks through the
Typecheck job. This frees one runner allocation. In the last separate
hosted observation, Migration Lineage ran for 22 s, including 9 s for
checkout and 3 s for Node setup. [Hosted run](https://github.com/Emanuele-web04/synara/actions/runs/44314113710)

The desktop build lane also runs the composer-focus Electron regression under
Xvfb. It covers navigation in previews, visible native views and renderer guests,
plus popup opener/POST/close behavior and deliberate browser input. The test
disables host focus emulation and checks focus, draft text and selection before
sending synthetic input. Run it locally with
`bun run --cwd apps/web test:electron:e2e visibleBrowserMcp.e2e.ts --grep 'preserves composer keyboard ownership'`
from an unlocked graphical session. It does not certify physical keyboard or IME
delivery on macOS or Windows.

Windows checks are grouped by package, removing six separate Vitest startups
while keeping the same runtime, lifecycle and migration test files. The credential
reader's filtered compilation test and native Bun PTY probe remain separate.

## Install scopes and caches

The shared setup action defaults to `full`. Typecheck, Core Unit, and Desktop
Build install the entire workspace. Other jobs select the dependencies they use.

- `static`: root and `@synara/scripts`, including its workspace dependencies.
  Identity, Windows boundary, formatting, lint, release smoke and CI contract
  tests all run. Root-only or root + shared installs cannot own release smoke.
- `runtime`: all workspaces except marketing. Windows runs every existing native
  PTY/process/filesystem/shutdown/recovery test with lifecycle scripts enabled.
- The `web` scope installs the root and `@synara/web`, including its workspace
  dependencies, for Web Unit and the six stable Browser jobs.
- The `server` scope installs the root, `@synara/cli`, `@synara/desktop` and
  `@synara/analytics`, including their Web and other workspace dependencies,
  for the three server unit shards and Desktop Build. The server host-usage
  tests import the Desktop relay and analytics Worker.
- Native release artifact builders exclude marketing with `--ignore-scripts`
  exactly as before. macOS device jobs select `@synara/scripts`, retaining their
  existing `--ignore-scripts`, Xcode pairs, probe, simulator smoke and diagnostics.
- Intel startup qualification (`qualify_intel`) selects `@synara/scripts` and
  `@synara/cli` with `--ignore-scripts`. The smoke also imports the server's
  supervised process teardown, so `@synara/scripts` alone cannot resolve `effect`.

The `full`, `web`, and `server` scopes use separate exact `node_modules` keys.
The install fingerprint includes the Node ABI, Bun configuration, manifests,
dependency resolutions and patch inputs. A release-only version bump leaves
the fingerprint stable because workspace links read the current checkout's
manifests. The first run with a new key seeds its archive.

After replaying a release bump on the Mac mini, Bun's frozen install took
0.49 s for Web, 0.59 s for Server, and 1.02 s for Full when reusing an installed
tree. With empty trees and a warm Bun download cache, the respective installs
took 3.14 s, 5.69 s, and 8.89 s. Every installed file and symlink matched
within each scope. These times exclude archive transfer and extraction.

Static, runtime, and Windows jobs install directly. On Windows, `RUNNER_TEMP` puts the
Bun package cache on the hosted checkout's drive so Bun can hardlink package
files. Each archive has one writer after a miss. Typecheck owns the full
Linux key, Web Unit owns the Web key, server shard 1/3 owns the server key,
and the macOS editor integration job owns its macOS key. Desktop Build
restores the server archive and extracts Electron from its separate runtime
cache after the frozen install. A cache miss still installs dependencies.
Frozen installation and lifecycle patches run on cache hits. Every scope uses
`--concurrent-scripts=1` to serialize the workspace `prepare` hooks that patch
the same TypeScript files. The September measurements below predate this
serialization.
Turbo persistence is opt-in (Desktop Build). Pull requests restore the newest
main entry and never save; only pushes to `main` save a per-commit entry, so PR
runs stop adding PR-scoped archives that no other branch can read.
OS, architecture and lockfile boundaries prevent incompatible archive reuse.
Test and typecheck task results remain uncached.

On the Mac mini, a frozen install into a fresh dependency tree with a warm Bun
package cache took 17.41 s for the full workspace and 11.69 s for the server
scope. The compressed archive fell from 692 MB to 502 MB. Before the scoped
key, the three server runners each restored the 933 MB full Linux archive
in 16–24 s. The scoped Linux restore remains unmeasured.

The former Desktop dependency archive was 1,058 MB and took 14.8 s to
save in the same run that seeded the 697 MB Server archive. On the Mac
mini with empty dependency trees and warm Bun download caches, Desktop's
frozen install went from 6.93 s to 4.40 s with the shared scope. Both
scopes passed the Desktop build, Worker dry-run and live Electron lifecycle
smoke. The native focus cases were collected and their fixtures built.
[Hosted archive measurements](https://github.com/Emanuele-web04/synara/actions/runs/44353945319)

Release smoke shares the static runner, removing one checkout/install/runner and
one duplicate identity scan. The platform-independent Windows boundary scanner
runs there once; native Windows validation is not removed. Release quality lanes
still install the full workspace and run the audited test suite while unsigned
preparation and packaging proceed in parallel. Packaging waits only for
preflight, the macOS icon catalog, portable JavaScript and Cua preparation;
`quality` and every `server_tests` shard gate GitHub and npm publication directly
(see [the release guide](../docs/release.md)). Signing, notarization, source
provenance, publication and production dependency staging are unchanged.

## Cross-platform setup measurements: September 14, 2026

Application baseline: `70f5ed0e4757c0f69891b258171da80d324f0e18`. The successful
[baseline main CI](https://github.com/Emanuele-web04/synara/actions/runs/34792874548)
took 323 seconds and 2,158 raw runner-seconds across 16 jobs. These are observed
samples, not a promise for every hosted runner. No percentage below describes an
entire signed release.

The [cross-platform install experiment](https://github.com/Emanuele-web04/synara/actions/runs/34822416944)
used three observations per variant on each runner, fresh worktrees and dedicated
empty `BUN_INSTALL_CACHE_DIR` directories. Variant order reversed on the middle
repetition. Linux/Windows included lifecycle scripts; both macOS variants used
the release workflow's existing `--ignore-scripts`.

```text
Install segment                              Full median  Scoped median  Reduction
Windows runtime                              42.33 s      32.90 s        22.3%
Linux static (root + scripts)                 27.85 s       7.55 s        72.9%
macOS ARM64 release dependencies              23.27 s      11.48 s        50.7%
macOS Intel release dependencies              61.12 s      42.69 s        30.2%
macOS ARM64 device dependencies               23.27 s       2.07 s        91.1%
macOS Intel device dependencies               61.12 s       7.02 s        88.5%
```

The corrected static scope was measured in a
[separate same-source Ubuntu job](https://github.com/Emanuele-web04/synara/actions/runs/34823971221):
7.55 / 7.47 / 7.68 seconds. Intel release measurements were noisy: full
61.12 / 269.19 / 54.96 seconds, scoped 29.68 / 42.69 / 106.97 seconds. Its median
improved but not every pair did. Linux runtime filtering measured 27.85 to 24.08
seconds, but full Linux jobs retain their healthy warm modules cache.

[Native artifact validation](https://github.com/Emanuele-web04/synara/actions/runs/34822950006)
passed Linux AppImage, Windows NSIS, macOS ARM64 DMG and Intel DMG builds plus
packaged-startup smoke with filtered installs. Both macOS native device probes
also passed. These were **unsigned build-only checks**, not signed publication or
all Xcode/simulator combinations.

## Critical-path attack

The previous warm confirmation
[run 34829293225](https://github.com/Emanuele-web04/synara/actions/runs/34829293225)
completed in 308 seconds and 1,943 raw runner-seconds (32.38 minutes). The browser
`chat-workflows` job was the critical lane, followed by server and component
partitions. The experiments below target those measured paths rather than adding
generic concurrency.

### Stable browser runtime preparation

The [runtime benchmark](https://github.com/Emanuele-web04/synara/actions/runs/34832610297)
ran three repetitions of Playwright `install --with-deps chromium` and `install
chromium` after the same browser-cache restore. Every browser-only repetition then
launched Chromium, created a page and verified DOM content.

```text
Preparation             Observations (s)         Median
--with-deps chromium     21.24 / 16.86 / 12.38   16.86
chromium only             0.75 /  0.55 /  0.65    0.65
```

That removes **96.1%** of this preparation segment. The hosted Ubuntu image
already contains the shared libraries needed by stable tests; `--with-deps` was
re-running apt and installing rendering fonts on every shard. The current
stable CI setup uses `playwright install chromium --only-shell` with a dedicated
cache. The browser config launches Playwright's default headless Chromium.
Nightly geometry retains `--with-deps` for its font and layout checks.

The stable browser jobs restore Chromium while setting up the workspace and
wait for both before running the Playwright installer. On a miss, only
`chat-follow` saves the original cache key after installation. In the cold
[pilot](https://github.com/Emanuele-web04/synara/actions/runs/44200709891),
all six jobs compressed the same archive and five lost the reservation.
In a [run with a warm Chromium cache](https://github.com/Emanuele-web04/synara/actions/runs/44326104528),
the six serial restores occupied 23 runner-seconds, including 3 seconds on the
critical job. Those durations bound the savings from overlap in that trace.

### ChatView three-way distribution

The same benchmark compared the current two complementary ChatView projects with
three complementary projects. All three paired repetitions preserved exactly 126
executed stable tests with no overlap or omission, and every candidate command
passed.

```text
Metric                         2-way median   3-way median   Change
Slowest test command              213.75 s       170.42 s    -20.3%
Summed test-command time          416.31 s       487.28 s    +17.0%
```

The accepted groups are follow/scroll/tool, project/worktree/approval/queue, and
a complementary fallback that owns every other current or future stable ChatView
case. This is deliberately a feedback-latency tradeoff: one additional runner is
used, while test bodies, assertions, timeouts and quarantine semantics stay intact.

### Server native three-way sharding

The [server benchmark](https://github.com/Emanuele-web04/synara/actions/runs/34833458963)
compared Vitest's existing native two-way shard assignment with native three-way
assignment. Each repetition ran both variants on the same runner and reversed
order in the middle repetition. Exact JSON inventories matched at 5,030 assertion
results (5,025 distinct inventory keys) with no shard overlap; all repetitions
passed. Repeated test titles account for the difference; their multiplicities
also match between variants.

```text
Metric                         2-way median   3-way median   Change
Slowest test command              212.26 s       174.46 s    -17.8%
Summed test-command time          400.41 s       406.44 s     +1.5%
```

The package remains serial internally (`maxWorkers=1`, no file parallelism); only
the number of independent CI shards changes. This is separate from the rejected
custom timing-aware sequencer below.

### Component native three-way sharding

The [component benchmark](https://github.com/Emanuele-web04/synara/actions/runs/34833550200)
compared the existing two native file shards with three native file shards. All
three repetitions preserved exactly 411 assertion results (408 distinct inventory
keys), including repeated-title multiplicities, with no overlap or omission and
passed.

```text
Metric                         2-way median   3-way median   Change
Slowest test command              231.85 s       190.19 s    -18.0%
Summed test-command time          389.11 s       437.00 s    +12.3%
```

Serial browser execution remains enabled inside each runner. One extra shard buys
lower feedback latency; the full-CI measurement decides whether its added compute
is acceptable.

### Component test processes on the same runner

The three component jobs run two Vitest shards each, pairing
`1/6` with `2/6`, `3/6` with `4/6`, and `5/6` with `6/6`. Each Chromium
process still runs its files serially with a separate loopback port and Vite
cache directory. The pair uses the job's existing compiler cache, which writes
complete entries with atomic rename. Any failed process fails the job.

On the Mac mini at `5d41b9585` with Bun 1.4.4 and Node 24.21.0, a single
`components 3/3` invocation took 129.14 s and concurrent `5/6` and `6/6`
invocations took 88.36 s (−31.6%). Both samples started with identical warm
compiler caches and fresh Vite caches. The JSON results matched all 440 case
names, outcomes, and multiplicities across 84 files. Thermal pressure stayed
nominal throughout. Linux runner time and the full hosted gate remain to be
measured in a comparable cohort.

The first hosted [draft run 44190364513](https://github.com/Emanuele-web04/synara/actions/runs/44190364513)
passed the gate in 318 s including queue. Its no-queue critical path was 308 s,
and it used 40.77 runner-minutes. All six browser compiler caches restored. The
three component jobs completed in 171 s, 180 s, and 205 s. The
`chat-workflows` job took 294 s and was the longest job on the critical path.

Across three hosted attempts with the paired layout, the median per-file test
times summed to 34.6 s in `5/6` and 90.6 s in `6/6`. The new placement puts
`EventRouter.browser.tsx` on `5/6` and moves three shorter files to `6/6`.
The other component files keep their native placement. The Vitest partition
contract verifies that each file has exactly one owner.

On the Mac mini, the pair took 89.55 s with native placement and 68.17 s with
the four moves. Both runs used fresh Vite caches and copies of the same warmed
compiler cache. All 440 cases across 84 files matched by full name, outcome and
multiplicity. The rebalanced hosted job passed in 169 s. Its preceding
sample took 211 s. Both restored the browser caches.
[Rebalanced hosted job](https://github.com/Emanuele-web04/synara/actions/runs/44307004109)

With those four pins, components 3/3 was the slowest component job in both
hosted runs that restored their caches, and components 2/3 was the fastest.
In [run 44368935032](https://github.com/Emanuele-web04/synara/actions/runs/44368935032)
the halves took 121 s (`1/6`), 128 s, 129 s, 141 s, 173 s and 171 s (`6/6`).
A trial pinned six short files from `5/6` to `3/6` and two from `6/6` to `4/6`.
On the Mac mini with the main-merged file set, a warm compiler cache and the
three pairs run like CI, the slowest half fell from 66.8 s to 61.2 s, and all
1,426 cases kept their outcomes. Hosted, it overshot. In runs
[44383201899](https://github.com/Emanuele-web04/synara/actions/runs/44383201899)
and [44384792991](https://github.com/Emanuele-web04/synara/actions/runs/44384792991),
`3/6` and `4/6` took 142–147 s while `5/6` and `6/6` took 108–115 s.
Components 2/3 became the slowest component job at 178–179 s, and components
3/3 took 143–148 s. In those runs the moved files took 21 s on `3/6` and 11 s
on `4/6`. The current placement keeps three of them on `3/6`, about 9 s, and
returns the other five to their native shards. In
[run 44389626369](https://github.com/Emanuele-web04/synara/actions/runs/44389626369)
the halves took 121 s (`1/6`), 129 s, 113 s, 118 s, 121 s and 126 s (`6/6`),
and the three component jobs took 154 s, 161 s and 165 s. The required gate
passed 184 s after the run was created and used 32.4 runner-minutes. The
browser, unit and Desktop jobs took 122–165 s. This is one sample. The two earlier runs of the
branch passed the gate in 240 s and 219 s. In the 240 s run, every file in
components 1/3 ran 35–40% slower than in other runs, with an unchanged file
set.

The keybindings warning case shares EventRouter's real route and WebSocket
fixture. The former standalone file mounted the app twice. In two cold hosted
runs that file took 81–83 s, with 1–3 s in the test body. On the Mac mini
with fresh compiler and Vite caches, the first component pair went from
96.18 s to 73.03 s. All 534 remaining cases matched, and EventRouter passed
its original 44 cases plus the moved warning case.

### Chat workflow fixture setup

The draft history test fills its long input in one action and uses real keys for
the caret and history checks. Three model picker tests advance the browser
clock through their original expiry windows while keeping the DOM and focus
assertions. On the same Mac mini with fresh Vite caches and equal warm compiler
caches, the four cases took 12.25 s before and 2.26 s after. The complete
`chat-workflows` job took 116.05 s before and 106.01 s after with identical
results for all 149 assigned cases.

### ChatView name groups on the same runner

Each ChatView lane runs two complementary name filters on its existing runner
in separate Chromium processes. Each process has its own port and Vite cache
directory. The two processes share the job's compiler cache. The stable
geometry quarantine applies to both halves.

In the first paired pilot on the Mac mini, with fresh Vite caches and warm
compiler caches, the
`chat-projects` sample fell from 70.47 s to 42.38 s. The warm
`chat-workflows` sample fell from 106.01 s to 58.01 s. The paired runs
passed all 87 and 149 assigned cases respectively, matching the serial case
names and multiplicities. The test launcher kept Vitest's environment intact
so it reused the compiler cache in both children. On GitHub, projects and
workflows ran in 181 s and 173 s with the paired processes and new Web setup.
The preceding pilot took 254 s and 243 s respectively.
[Paired pilot](https://github.com/Emanuele-web04/synara/actions/runs/44200709891/attempts/1)

On a cold compiler cache, paired browser processes coordinate per entry. The
reader reuses the writer's atomic result or compiles independently if the claim
cannot be used. The test filters, browser profiles and Vite caches stay separate.
On the Mac mini, the complete cold `chat-workflows` pair took 90.54 s before and
85.26 s with the prototype. Toggling coordination in the final code measured
96.65 s disabled and 93.02 s enabled, with process CPU time falling from
331.18 s to 250.37 s. The final runs passed the same 149 cases, and all 1,507
common compiler cache entries were byte-identical. The hosted impact remains
unmeasured.

Each claim directory holds an `owner` file with the process ID and host of
the process compiling the entry. A waiter keeps waiting while that process is
alive and takes the claim over at once when it has exited, belongs to another
host, or never recorded an owner within 2 s. A 5-minute cap bounds anything
else. The first version gave up after 30 s and compiled again. Cold ChatView
compiles took 95–148 s in the hosted compiler guard. With a 35 s fixture
transform, the waiter finished at 65.1 s and the transform ran twice. With
owner checks it finished at 35.1 s and ran once.

A process that exits during a compile leaves its `.lock` claim directory, and
a failed write can leave a `.tmp` staging file. The setup action deletes both
kinds of leftovers from a restored archive before any test process starts. The
CI contract test runs that exact shell against a fixture cache.

The follow lane now runs the streaming-follow matrix in one process and its
other cases in the second. Pane and detached-reading cases join the second
follow process. Editor and tab navigation cases join the projects lane.
With fresh Vite caches and matched warm compiler caches on the Mac mini,
follow took 64.96 s before and 47.78 s after, projects 41.72 s and 51.26 s,
and workflows 55.72 s and 44.36 s. The slowest ChatView lane fell from
64.96 s to 51.26 s. All 265 stable cases passed once per variant. The four
quarantined cases still run in the geometry lane. GitHub schedules six
browser jobs. The final layout has yet to run on hosted Linux.

### Nine browser jobs

The six browser jobs were the slowest lanes of every run: 170–178 s at the
median in the 58 most recent runs, against 147–148 s for the next lanes. In
[run 44935499084](https://github.com/Emanuele-web04/synara/actions/runs/44935499084)
the twelve browser processes took 77–167 s each. A component process spent
47–87 s on per-file module loading and 51–65 s in tests for about 42 files. A
ChatView process spent 60–101 s in tests.

The browser lane is now nine jobs of two processes each. The component files run
as ten native Vitest shards on five runners instead of six shards on three. The six-shard pins are gone because they were
measured for that layout. In the first two runs of the new layout shard 9/10
took 109–110 s beside 51–52 s for 10/10: native placement puts
`EventRouter.browser.tsx` (40 s of tests) on 9. Five files now move from 9 to
10, which evens the estimated load of the pair at about 72 s each. ChatView
keeps its three projects and runs as eight processes instead of six.

Each ChatView project is split by the length of the full test name modulo its
slice count (`VITEST_BROWSER_CHAT_SLICE=2/3`), replacing the keyword pairs. Every
name has exactly one remainder, so the slices of a project are complete and
disjoint by construction and a new case needs no keyword. With the per-test
times of that run the slices hold 56 and 71 s of tests for `chat-follow`,
62, 50 and 56 s for `chat-projects` and 80, 50 and 56 s for `chat-workflows`,
against 60–101 s before. `scripts/browser-ci-partitions.test.ts` checks every
example case against exactly one process and rejects a malformed slice; the CI
contract test checks that the matrix runs each slice and each shard once.

A run now needs 18 runners at once (nine browser jobs and nine other lanes) of
the account's 20, up from 15. Two overlapping runs already queued before; they
queue for longer now. The first three ChatView jobs and the first two component
jobs keep the compiler archive names main already saves. The other four jobs
borrow the component donor archive on a pull request and seed their own on
main.

### Desktop lifecycle smoke during the build

The lifecycle smoke bundles its own fixture. The Desktop Build job verifies it
while the desktop pipeline builds, then waits for a successful build before
running the analytics build, Electron navigation focus smoke, and preload
check. Both Electron smokes run in sequence.

On the Mac mini with cold build outputs and Turbo cache, the build and
lifecycle smoke took 39.09 s and 21.56 s serially. The same build and lifecycle
checks finished in 36.61 s together, and the generated preload passed its CI
check. The separate navigation smoke timed out while acquiring initial macOS
window focus in both the serial run and an isolated reproduction. The local
overlap timing covers the build and lifecycle. Desktop Build finished in 188 s
on Linux with both Xvfb smokes and the preload check green. The earlier pilot
took 227 s. Both restored dependency caches against different base lockfiles,
so the difference includes runner and cache variation.
[Linux pilot](https://github.com/Emanuele-web04/synara/actions/runs/44199353941)

### Web dependency and Chromium archives

Across 56 cache hits in eight hosted runs, restoring the 933 MB full workspace
archive took 21.39 s at the median and 25.80 s at p90 in Web Unit and the six
stable Browser jobs. The pilot Playwright archive was 282 MB and contained both
headed Chromium and its headless shell.

On the Mac mini, a single cold frozen install per scope took 27.96 s for `full`
and 11.60 s for `web`. The resulting trees compressed to 692 MB and 276 MB using
the same tar and zstd settings. With the smaller tree and a separate Playwright
directory containing only the headless shell and FFmpeg, all six stable Browser
jobs passed. They exercised 252 component files exactly once and matched the
265 assigned ChatView cases. Web Unit matched all 6,279 outcomes, including its
three existing skips.

On Linux, GitHub saved a 341 MB Web dependency archive and a 108 MB Chromium
archive. The first run created both caches and passed the gate in 217 s. The
same-head repeat restored both archives in every consumer and failed in a
server reporter test.
[Cold run](https://github.com/Emanuele-web04/synara/actions/runs/44200709891/attempts/1),
[Warm run](https://github.com/Emanuele-web04/synara/actions/runs/44200709891/attempts/2)

The Electron download cache is keyed by the `electron` entry in `bun.lock`.
`.github/scripts/lockfile-package-key.mjs` hashes that line, including nested
resolutions, so a release version bump keeps the cache. Desktop Build computes
the key in 40 ms after Node setup. A miss cost 1.7 s in
[run 44383201899](https://github.com/Emanuele-web04/synara/actions/runs/44383201899).
The Chromium archive keeps its `bun.lock` key. A trial keyed it the same way,
but the extra step ran before workspace setup on the runner's cold Node and
took 0–6 s in each browser job. The miss it avoids once per release cost
2–3 s per job, because Playwright's CDN download is fast. Turbo also keeps its
lockfile key. Turbo task hashes include each package's `package.json`, so a
release bump misses every task whichever archive is restored.

### Web Unit worker-pool trial

Mac mini comparisons through Turbo used three workers with the Vitest result
cache disabled. Each seed was run with both pools, and threads ran first for
seed 7301.

| Shuffle seed |   Forks | Threads |
| ------------ | ------: | ------: |
| 3113         | 62.27 s | 52.21 s |
| 7301         | 56.89 s | 52.77 s |

All 503 files and all 6,279 case names, results and multiplicities matched
across the four runs. The Ubuntu trial then exposed a timezone failure in
`inbox.logic.test.ts`. The test changes `process.env.TZ` to exercise the Rome
daylight-saving transitions. A Mac mini replay launched in UTC reproduced
the failure in threads. All 17 cases passed in forks.
[Hosted Web Unit trial](https://github.com/Emanuele-web04/synara/actions/runs/44307004109/job/134811090010)

The CI config now runs that file in a fork and the rest of the Web Unit
suite in isolated threads. The worker limit is shared across both projects.
With three total workers and the compiler-first schedule, matched Mac mini
comparisons through Turbo measured 53.76 → 49.92 s for seed `1795008673311`
and 60.20 → 54.83 s for seed `7301` (mixed pool first). Both comparisons
matched all 6,279 case outcomes and multiplicities across 503 files.
An initial attempt at seed `7301` also matched coverage, but the fork arm
ran during a host load spike, so its timing was excluded. The mixed pool
has local measurements only.

### Web Unit compiler scheduling

The first scheduling change started the 49-case chat compiler guard in Web
Unit's first worker wave. The other files and individual cases still used
Vitest's seeded shuffle. The full Mac mini suite under seed
`1795006867144` took 64.41 s with its original schedule and 54.85 s with the
guard first. The guard started at 37.21 s and 0.14 s, respectively. Both
runs matched all 6,279 case outcomes and multiplicities across 503 files.
An earlier seed (`2198`) had nearly identical wall times (54.85 s and
54.52 s). The scheduling change targets the late-start tail. The hosted unit
job using seed `1795006867144` reported the compiler guard near the end of the
file results, after 147.48 s of execution. The next hosted Web Unit ran with
the new schedule and reported the guard near the middle. Both jobs passed all
6,276 active cases. Job wall time was 261 s and 262 s respectively, so these
samples establish the earlier completion order but no hosted wall-time saving.
[First hosted run](https://github.com/Emanuele-web04/synara/actions/runs/44309338095),
[Hosted scheduling check](https://github.com/Emanuele-web04/synara/actions/runs/44314113710)

The compiler guard now runs alongside the existing Core tests on their
runner, which already installs the Web dependencies. Web Unit selects the
other two Vitest projects. The compiler command fails when neither guard file
is found, the CI contract test checks that both files exist, and the required
aggregate gate still checks the whole Unit matrix.

Two local comparisons on the Mac mini included the app source at main
`5975b5238` and used three Web Unit workers. Moving the compiler guard
reduced the Web Unit command median from 53.64 s to 40.84 s. The combined
test inventory matched all 6,279 cases by name, outcome and multiplicity.
In the first Core comparison, the runner commands took 74.12 s before
and 71.45 s with the compiler guard. Summed Web and Core command time
fell from 127.76 s to 112.44 s in that comparison. Reversing the Core run
order measured 71.91 s before and 70.79 s with the guard. Placing the compiler
guard alongside warm typechecking instead added about 14 seconds to
the summed time. Hosted timing remains unverified for the new layout.

In a later Mac mini run, `ChatView.tsx` took 26.68 s of the guard's 37.0 s of
compile time, `Sidebar.tsx` 6.71 s, and the other 47 modules 3.6 s together.
Hosted, the single-file guard took 107–139 s on one worker and finished last
in Core. ChatView now has its own `ChatView.compiler.test.ts`. Both guard
files register their cases through `src/test/hotPathCompiler.ts`, and Core
runs them with two workers. On the Mac mini the guard took 32.6 s with two
workers, against 37.8 s for the single file and 44.7 s for both files on one
worker. ChatView's own compile sets the floor. Hosted, the guard took 123 s
and 95 s with two workers in runs 44383201899 and 44384792991, and Core took
170 s and 146 s.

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
stage. On the Intel leg these stages took about 117 s. Windows packages in one
step. Compiling the AppSnap Swift helper beside the install instead was tried
and removed: on the Intel runner it took 184 s there against 59 s in the
prepare phase and moved the start of packaging by 8 s.

### Startup smoke in the packaging job

Every leg packages on a runner of its own architecture
(`release-build-scope.test.ts`), then signs, notarizes, records provenance, runs
Defender on Windows, smokes packaged startup and only then uploads
`desktop-<platform>-<arch>`, which the publisher downloads. A failure after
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
