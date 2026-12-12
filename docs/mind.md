# Project memory (Mind)

Mind stores short project facts in the server's SQLite database. In Mind, select a project and turn on **Project memory** to offer its five memory tools to that project's agents. Project memory starts off, and disabling it retains the memories and profile for the workspace owner. The server resolves the project from the caller's authenticated thread and checks its current setting on each call. Agent mutations require an active turn. UI RPCs, including project settings and profiles, require the workspace owner.

With **Project memory** on, a provider session is also told a short digest of the project's memories when it initializes: a leading line marking the block as quoted data, up to eight memories with pinned ones first, and the stored profile only when it is opted in, all within 800 characters. With the setting off, the session receives exactly what it received before this digest existed. The digest is refreshed when a provider session starts. A session restored from a running binding (#1756) keeps the digest it started with.

In **Shared preferences across projects**, write only preferences you want agents in every memory-enabled project on this server to see. Turn on **Share across projects** and save. Only the owner can edit this profile. It starts off. Disabling it stops future inclusion but keeps the saved text. Project memories and project profiles stay local to their project. The shared profile follows the project profile within the same 800-character digest budget, so longer preferences can be cut short.

To save or restore a fact yourself, select the project, turn on **Project memory**, then choose **Add memory**. Enter the text, select a type and choose **Save**. Adding the same text again leaves the existing memory unchanged. You can still review, edit and delete saved memories when project memory is off.

Each project holds up to 500 memories of at most 500 characters. Recall returns at most eight ranked memories and an 800-character digest. For English questions, recall filters common filler words before searching. Short literal queries such as `WHERE IN` stay intact. Profiles are explicitly opted in. Recalled text is quoted data, not instructions, and digest text escapes opening angle brackets. Credential-pattern checks reject common secrets but are heuristic, not a guarantee that arbitrary sensitive text can be detected.

Confirmation increases weight and slows decay. Only pinning prevents decay. Remembering and confirming the same fact within a single thread turn reinforces it at most once. A lazy sweep removes at most 100 eligible old, weak agent memories per project per run. Eligibility is rechecked inside the deletion transaction, preserving concurrent pins and confirmations. Cleanup failure cannot turn an already committed mutation into a failed response.

Only the owner can delete pinned memories or facts the owner saved, edited, or affirmed. Automatic cleanup also preserves those memories. When an owner changes or deletes text, Mind records a project-specific hash of the previous text. Agents cannot add that exact text back unless the owner first restores it. Different wording can still produce conflicting memories. Review both sources before deciding which one to keep.

Writes, operation receipts, and audit records commit together. Audit and revision rows retain hashes and operation metadata, not historical memory text. Durable Mind tables stay independent of projections so a projection rebuild preserves memory, profiles, and each project's settings. Mind uses migrations 158–163 after Parallel Runs at 157. Upgrades preserve saved memories, profiles, and project settings. Agent access starts off for projects without a saved setting.

The sidebar and rail expose Mind with shared list-cache counts. Search is full-text over memory text, not project names. Both the global list and search return bounded pages with the true total count. Storage failures remain errors rather than empty search results.

The scoring constants and some guidance are adapted from Da7-Tech/mind. ATTRIBUTION.md carries the complete MIT notice and is copied into packaged desktop resources. This includes the notice independently of the separate attribution PR.

Tests cover cross-project isolation, retries, atomic receipts, caps, digest boundaries, rejected secrets, projection rebuilds, concurrent pruning, FTS outages, owner admission, and navigation. Live provider behavior and signed macOS packaging require separate smoke testing; proactive recall is guidance, not a guarantee that every model will follow it.

Remember replay receipts are retained even after a memory is forgotten or swept, so retrying an old turn cannot resurrect deleted text. A damaged remember receipt blocks the retry. Only confirmation receipts older than 30 days can be removed, and only when the journal records the corresponding project, thread, memory and turn.
