# Managed provider accounts

Settings → Accounts shows managed logins beside existing named provider instances. Each managed slot has a stable instance ID, and the existing new-chat account selection determines the default. Connecting or restoring an account leaves that default alone. Existing chats keep their persisted provider, instance, slot, and binding generation. Native account 0 uses the provider's own login. Older managed chat pins keep their saved slot, and other legacy and externally imported chats remain on native account 0 unless explicitly created with a managed binding.

To create a managed account, open **Add account**, select a supported provider, and choose **Managed sign-in**. Choose the available sign-in method and complete the connection. The existing Add account form still creates ordinary named profiles, including profiles that point at a custom directory.

## Supported surfaces

- Agent API keys: Codex, Claude Code, Cursor, and Grok.
- Managed browser/device login: Codex, using its official CLI with an isolated file-backed credential store.
- Managed desktop-app profiles: unavailable. Claude Desktop isolation is not verified; setting CLAUDE_CONFIG_DIR does not prove desktop isolation.
- Optional terminal shims: supported on macOS/Linux. Windows shim installation is refused. Runtime process launch still uses the shared platform boundary.

Keys are saved locally and are not considered provider-verified merely because storage succeeded. Connection success does not imply that the account became the default. The UI reads the actual account snapshot before describing the active identity.

## Ownership and isolation

All provider-account RPCs require an authenticated owner session. Ordinary paired clients cannot read machine-global identities, connect credentials, change defaults, disconnect accounts, launch apps, or install shims.

Account roots are separate for Stable, Beta, Canary, and development desktop identities. The machine-wide root is selected by `resolveAccountRoot`; `SYNARA_ACCOUNT_HOME` can override it for an explicitly isolated installation or test. API keys are private 0600 files under a 0700 account root. The optional launcher reads the same records as the server. Managed Grok terminal launches clear inherited credential paths and xAI endpoint overrides before selecting credentials. Managed Claude agent launches and terminal shims share the server’s credential isolation policy, clear inherited cloud authentication and routing overrides, and pin their home and secure-storage configuration. Ordinary named instances retain their own credentials and endpoint settings. A managed instance references its immutable account record, and its settings contain no credential copy. Managed launch resolution supplies ephemeral credentials and an account-specific home before continuation validation and process preparation. Runtime persistence retains the non-secret binding and redacts environment values.

Forks preserve the source account binding. Reconnecting the login advances its generation. An existing chat stays pinned and needs confirmation before switching to the new generation. Missing credentials, conflicting pins, disconnected slots and unavailable account resolution prevent launch. Disconnecting makes the instance unavailable. It does not select another account in the composer.

## Crash-safe commit boundary

The account record is the commit point. A new reservation keeps its recovery marker until the record exists. Startup recovery removes incomplete reservations together with staged secrets outside the ordinal directory.

API-key reconnects stage a versioned secret and select it with one atomic record update. OAuth reconnects similarly stage a separate home generation. OAuth cancellation and finalization share the provider transaction lock: cancellation before finalization wins prevents a commit; if finalization wins, a concurrent cancel request returns the committed success. Cancellation waits for verified login process-tree exit before removing its staged home. If exit cannot be proved, the operation fails and the private staged home is retained. Failed provider exits also retain staging when descendant exit was not observed. Cancellation is reported only after both verified process exit and staged-directory cleanup complete. Startup recovery also retains interrupted OAuth staging: a server PID or expired login deadline does not prove that a login child has exited. Old records continue to resolve old credentials until the new record commits; a failed activation write never rolls an old secret under a new record. A post-rename durability error does not authorize deleting the credential already selected by that record. Earlier home generations remain private and are not removed underneath a running provider.

Provider mutations are serialized with a reentrant in-process lock and the existing cross-process filesystem lifecycle lock. Recovery treats unknown process liveness conservatively and removes the provider's pending directory only when it is empty. The standalone launcher validates record identity and credential versions rather than silently accepting a record from another slot.

## Terminal integration

Installing integration creates marked provider shims in the account root's `bin` directory. The user must place that directory appropriately on PATH. Installation and removal refuse to overwrite or remove unrelated executables. Packaged builds stage a self-contained launcher next to the server bundle; source checkouts use the launcher workspace. Each installed shim pins its account root, so a terminal without desktop flavor variables still uses the installation that created it. No shell profile is edited automatically.

## Verification limits

Tests use temporary roots, synthetic credentials, fake provider executables, and injected adapters. They cover transaction failure points, cross-instance locking, native/fork account preservation, owner admission, provider environments, launcher packaging, and UI state. They do not prove real provider authentication, billing, signed desktop execution, or managed desktop-profile isolation. Do not describe those as verified without a separate live check.

### Restore and renew

Hidden accounts appear in Settings → Accounts with a Restore button. Restoring makes the same slot visible again without activating it or altering its credentials.

After reconnecting a managed account, open the affected thread's Environment → Account section and choose **Use reconnected account**. Only the owner can confirm the change, and the server rechecks the exact old and new generations. It rejects active turns and background tasks, changed slots, stale generations, and unrelated custom instances. It stops the old runtime before committing the renewed binding and clears the provider-native continuation because a new login may represent a different principal. The confirmation explains that the next turn may send the conversation's history to the renewed account. If cleanup fails or another reconnect happens first, refresh before trying again.

Disconnect blocks subsequent launches. The standalone launcher's legacy active-slot pointer can be reset separately from the composer's named-instance preference. Running processes and immutable retired credential and home generations remain owned by the installation. Stop sessions before retiring the private account directory.
