# Synara Canary

Synara Canary is a frozen local build of a chosen remote Git ref. It is intentionally separate
from both Synara Stable and the HMR development process.

## Isolation

- App name: `Synara Canary`
- Bundle ID: `com.emanueledipietro.synara.canary`
- Desktop origin: `synara-canary://app`
- Synara data: `~/.synara-canary`
- Electron profile: `synara-canary`
- Managed source: `~/.cache/synara-canary/source`
- Runtime log: `~/.synara-canary/canary.log`
- Updates: only through the Canary scripts; the production updater is disabled

Canary starts with an empty data directory. It never copies or shares Stable data.

## Install and update

After the Canary tooling has landed on `main`:

```bash
bun run canary:setup
bun run canary:update
```

Both commands fetch `origin/main`, install from the lockfile, build static desktop/server assets,
run the release smoke test, and start the resulting commit. Source edits in another worktree do not
affect the running Canary.

While this change is still a stacked PR, it can be tested explicitly from its remote branch:

```bash
bun run canary:setup -- --ref codex/synara-canary
```

Later `canary:update` calls keep using that tracked ref automatically. After this PR lands on `main`,
switch the installation to the normal channel once:

```bash
bun run canary:update -- --ref main
```

## Operations

```bash
bun run canary:start
bun run canary:stop
bun run canary:status
bun run canary:rollback
```

`canary:rollback` rebuilds and starts the previous successful commit. An update refuses to overwrite
tracked edits in the managed source checkout. If a new build fails, the script restores and rebuilds
the previous commit before restarting Canary.

Paths can be overridden without touching Stable:

```bash
SYNARA_CANARY_HOME=/path/to/data \
SYNARA_CANARY_SOURCE=/path/to/source \
bun run canary:update
```

## Running Dev beside Canary

Use a named dev instance and a separate home:

```bash
env -u SYNARA_AUTH_TOKEN \
  SYNARA_DEV_INSTANCE=my-feature \
  bun run dev -- --home-dir ./.synara/dev-my-feature
```

Canary remains pinned to its compiled commit while the development instance continues to use HMR.

## Claude chat identity experiment

This local experiment runs by default only on Canary. It tests whether the five-hour usage meter changes
when Synara identifies interactive chat processes by name. The
[Agent SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript#options) documents
`CLAUDE_AGENT_SDK_CLIENT_APP` for identifying an app. It does not document the separate
`CLAUDE_CODE_ENTRYPOINT=synara` setting. Confirm support with Anthropic before wider rollout.
The SDK version stays visible. Neither the effect on usage nor feature parity is established.

Use a Canary build containing the change and a chat in a single-folder project. Use the
default Claude CLI on macOS or Linux with a Pro, Max or Team login.
The most recent live CLI account check must match the local profile. This comparison makes
no extra sign-in or usage request. The on-disk readiness cache omits account identifiers.
After a server restart, Claude keeps the SDK defaults until a live provider check succeeds.
For a reproducible trial, use **Settings → Providers → Refresh status** before starting
the chat. This is separate from refreshing the usage meter.

For a linked worktree, the Git pointer must match the server's project root
and both checkouts must pass the settings check. The main checkout is never added as a
tool directory. A missing root, Auto mode, custom account routes, ambiguous settings and
background launches keep the SDK defaults. A running process keeps its original identity.
Recovery during a user send or steer checks the current settings again. The chat origin
is never taken from saved runtime state.

1. Stop Canary before each switch. Run the baseline with
   `SYNARA_CLAUDE_CHAT_IDENTITY=0 bun run canary:start` and the experiment with
   `bun run canary:start` with the flag unset. Check for `claude.canary.chat_identity_enabled`
   at startup in the enabled run. For each trial, verify the new session
   logged `claude.session.synara_chat_identity` in the Canary log only in the enabled run.
   Discard a trial if it fell back to the default.
2. Compare blocks of equivalent tasks with distinct inputs of the same size, alternating
   the order across windows. Replaying a prompt verbatim can give the second arm a cache
   hit. Keep the account, CLI and SDK versions, model, effort, project revision, tools,
   cache writes, cache reads and cache lifetime matched. Avoid concurrent usage. Record
   five-hour and weekly percentages and resets from the same source at block boundaries.
   The SDK event and the account meter can disagree at a boundary. Discard blocks spanning
   a reset. Report the work completed per percentage point separately from token counts.
   A single shared tick cannot establish the relative rate.
3. Check task results, approvals, tool availability, Artifacts, streaming, cancellation and
   resume. Keep the experiment off if gains are unclear or behavior regresses. To roll back,
   stop Canary and start it again with the flag set to `0`. No profile or database edits are needed.
