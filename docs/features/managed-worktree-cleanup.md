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
directories inside the checkout. On Linux, it also checks the live PTY's current
directory. Automatic removal, including archived-thread
retention, rechecks usage, settings, and Git state under the same lifecycle
fence as running turns.

Ignored files are not part of the recovery snapshot unless `.worktreeinclude`
lists them, and ordinary Git worktree removal still deletes them. After a verified
merge, cleanup treats ignored files under `node_modules` as disposable, including
in nested packages. Keep local edits outside those directories. A nested Git
repository, an `.env` or `.env.*` file, `.npmrc`, or a `.key` or `.pem` file in
those directories blocks cleanup. Other ignored files outside `.worktreeinclude`
still block removal. This exception does not apply to ordinary retention.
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
