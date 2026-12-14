# CI quality gates

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`. It has six independent execution lanes plus one aggregator job, so a platform-specific or release-specific regression is visible separately from the rest of the pipeline.

Five of the six lanes detect code changes themselves (`Detect code changes`); `static-fast` always runs. On a docs-only change the work steps after detection are skipped, and `quality` requires all five detecting lanes to reach the same decision. Every lane enforces a per-job time budget; install scope, cache, and budget details live in `.github/CI.md`.

## Quality gate

`Format, Lint, Typecheck, Test, Browser Test, Build` (job id `quality`) is the branch-protection gate. It runs no commands itself — its only step, `Aggregate lane results`, needs all six lanes and fails if any of them failed or if the detecting lanes disagreed on the code-detection decision. The display name is the historical pre-lane name, kept because branch protection references it.

## Static checks (fast)

`Static Checks (fast)` (job id `static-fast`) runs on Ubuntu and blocks on:

- the CI contract tests (`node --test .github/scripts/*.test.mjs`);
- Synara identity/brand validation (`bun run brand:check`);
- the Windows runtime boundary check (`bun run windows-runtime:check`);
- localization catalog coverage (`bun run i18n:coverage`);
- `bun run fmt:check`;
- `bun run lint`;
- the release-smoke step `Exercise release-only workflow steps` (`node scripts/release-smoke.ts`), which exercises release-only scripts and policy checks on every PR without publishing artifacts and runs the identity check with a production-style dependency install.

## Static checks (typecheck)

`Static Checks (typecheck)` (job id `static-typecheck`) runs on Ubuntu and blocks on:

- typechecking and Effect diagnostics (`node scripts/typecheck.ts --only=types` and `--only=effect`);
- the `Verify released migration lineage` step (`node scripts/check-migration-lineage.ts`), which fetches release history and verifies that released `(id, name)` migration pairs have not been renamed or renumbered. Those identifiers are persisted in user databases, so this is a compatibility gate rather than a formatting convention.

## Unit tests

`Unit Tests (<pkg>)` (job id `unit`) runs the Vitest suite on Ubuntu as a matrix over `core`, `web`, and `server 1/3`–`server 3/3`, with `fail-fast: false` so every shard reports complete signal. The lane also verifies the Linux `node-pty` native dependency and the chat hot-path compiler guard.

## Browser tests

`Browser Tests (<name>)` (job id `browser`) runs the stable Chromium browser-test suite on Ubuntu as a matrix over chat lanes (`chat-follow`, `chat-projects`, `chat-workflows`, `chat-mixed`) and five `components` shards. Each lane installs the Playwright headless Chromium shell, pre-compiles the slowest React Compiler modules, and runs two browser-test projects in parallel.

Linux geometry/pixel browser tests are quarantined in the nightly workflow (`.github/workflows/ci-nightly.yml`, job `Browser Tests (Linux geometry quarantine)`) while the tracked rendering differences in `apps/web/BROWSER_TEST_QUARANTINE.md` are resolved. Untagged browser tests still run in the blocking stable suite above.

## Desktop build

`Desktop Build` (job id `build`) runs on Ubuntu and blocks on:

- the desktop build pipeline (`bun run build:desktop`), with the Electron sandbox helper configured;
- a live Electron browser-lifecycle smoke and a browser-navigation composer-focus check under Xvfb;
- the analytics dashboard build and Worker dry-run deploy;
- portable bundle-size budgets;
- preload bundle output verification;
- server performance budgets.

## Windows process regression

`Windows Process Regression` (job id `windows_process`) runs on Windows Server 2022 and covers behavior that Linux cannot validate reliably, including:

- Bun/`node-pty` startup;
- Windows-safe process planning and Effect process spawning;
- desktop backend shutdown;
- migration recovery markers;
- desktop migration recovery;
- migration backup/restore and replay.

## Desktop releases

`.github/workflows/release.yml` builds tagged desktop releases for macOS arm64/x64, Linux x64, and Windows x64 from one verified source commit. Publication uses platform signing/notarization credentials where required; build-only workflow runs may produce unsigned artifacts when publication is disabled.

The release workflow also verifies source and artifact provenance before publication. See `docs/release.md` for the current signing, provenance, and release checklist.
