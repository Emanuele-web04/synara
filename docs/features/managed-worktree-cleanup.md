# Cleanup after a pull request is merged

In **Settings → Worktrees**, enable **Remove archived worktrees after merge** to allow
automatic cleanup of eligible managed worktrees. This setting is off by default
and applies to the current server. Cleanup runs through the existing worktree
pruning paths, including worktree inventory refresh and conversation retention.

A worktree is eligible only when every conversation that owns it is archived,
has no active or unresolved provider work, and has a recorded pull request.
GitHub must confirm that each pull request was merged and that its head branch
and commit match the worktree's current branch and HEAD. Local ancestry alone is
not sufficient, so squash and rebase merges use the same exact-commit check.

Dirty files, detached HEADs, missing pull request data, lookup failures, enabled
continuation automations, and unresolved provider work preserve the worktree.
Cleanup also checks for other chats, projects, and live Synara terminal launch
directories inside the checkout. If a live terminal's current directory cannot
be verified, automatic cleanup skips the worktree rather than guessing from the
terminal's launch directory. Automatic removal, including archived-thread
retention, rechecks usage, settings, and Git state under the same lifecycle
fence as running turns.

Cleanup is never silent: after a sweep removes merge-verified worktrees, Settings →
Worktrees reports which checkouts went away and where their recovery snapshots live.
The notice stays until a later sweep replaces it with its own removals.

After a verified merge, cleanup moves ignored `node_modules` directories into
the recovery snapshot under `dependencies/`, preserving their relative paths
and local edits. This does not free their disk space until the snapshot expires.
If removal fails, cleanup tries to put them back. If it cannot, recover them
from the snapshot. Tracked dependencies, nested Git repositories, `.env` and
`.env.*` files, `.npmrc`, `.key` and `.pem` files inside these directories block
cleanup. Other ignored files must be listed in `.worktreeinclude`. Ordinary
retention does not move dependency directories.

Cleanup also keeps checkouts with nested Git history or files that Git's index
flags hide from ordinary change detection.

Cleanup saves a recovery snapshot under the same lifecycle fence. Before
ordinary Git removal, it verifies that included ignored files still match the
snapshot. A changed file, snapshot failure, or locked worktree preserves the
checkout for a later pass. Automatic cleanup preserves the local branch ref.
New recovery snapshots live in `worktree-snapshots` under the configured Synara
data directory and expire after 30 days. For manual recovery of older snapshots,
use `~/worktree-snapshots`.

This setting removes eligible worktree directories; it does not automatically
merge branches. Explicit removal remains available through the existing
Worktrees controls.
