# Synara Remote early access

**Synara Remote** is a separate tester app that installs and updates side by side
with Synara (Stable). It never shares Stable's data directory or update feed.

## Release notes

Remote .39 fixes photo/file transfers from a controlling desktop to a connected computer. Uploads and cancellation retain their original owner; image previews, fullscreen and downloads use the authenticated controlling window. Expired or lost image grants recover once without changing row geometry; persistent failures keep Retry. This desktop update preserves data and pairings and requires no hosted API or companion release.

Remote .38 brings Pin, Archive and Done/Undo to connected-computer rows in Activity, Priority and the sidebar. Hover or keyboard focus replaces the remote marker with the same controls used locally; Undo stays visible in the controlling window and targets the original computer. This desktop-only change preserves pairings and does not require an API or iPhone/iPad update.

Remote .36 shows each subagent's existing provider model and explicitly selected effort directly in active and completed dock rows. Missing values stay hidden, and existing task controls are unchanged. This desktop update does not change the API, connector or provider runtime and does not update the iPhone or iPad app.

Remote .35 retains eligible local Markdown images privately with completed replies and adds Retry for failed previews. The host resolves relative paths and registered worktrees; file grants remain confined to the requested file. An image missing before it could be retained still needs the original file restored. Universal TestFlight build 159 includes the matching image recovery and SVG retry fixes, and removes an unsupported prewarm request that could disconnect hosts. Update desktop and mobile separately.

Remote .35 bundles cloudflared 2026.10.3 for the [eMudhra certificate trust fix](https://blog.cloudflare.com/emudhra-certificate-compromise/). Updating Homebrew alone does not replace the helper inside Synara Remote. The app's declared minimum remains macOS 13; the vendor connector executable declares macOS 15, as the previous bundled version also did. Connector operation on macOS 13–14 remains unqualified; do not disable TLS verification or lower the executable's metadata to work around this.

Remote .32 adds guarded recovery for blocked Claude deliveries. Use Stop before Unblock when the runtime still needs to retire; a Stop request alone does not confirm cleanup. Restarted hosts distinguish inherited deliveries from locally adopted runtimes. Uncertain messages are never automatically replayed. The matching iPhone/iPad recovery controls require TestFlight build 156 or newer; update each app separately.

Remote .20 and universal iOS/iPadOS build 141 align resource validation with phone-created thread identifiers. Update both ends for attachment and voice transfers; old hosts reject those identifiers. Existing pairing, authorization and upload-size limits remain in force.

## Identity

The `remote` flavor uses `com.emanueledipietro.synara.remote`, the
`synara-remote://app` renderer, `~/.synara-remote` data and the `synara-remote`
Electron profile. An explicit `SYNARA_REMOTE_HOME` may override its home; an
inherited `SYNARA_HOME` cannot redirect it.

`vX.Y.Z-remote.N` selects the `remote` updater lane. Remote accepts only Remote
updates, never replaces Stable, never becomes GitHub Latest and does not
publish the CLI. From Remote .14, distribution targets macOS Apple Silicon,
Windows x64 and Linux x64. Windows has its own NSIS registration, and Linux
uses `synara-remote` for its executable and window class. It uses the existing
Synara artwork. Remote enables the existing pre-release feature gates (see
[Pre-release features](release.md#pre-release-features)) and runs diagnostics
with `flavor: "remote"`, without raw crash dumps. It starts with its own local
data: no Stable import runs from Remote.
Signing in to the same account preserves access to account-owned cloud data and paired computers;
local conversations remain owned by their original app home.

Remote .14 also supplies its hosted account API on a normal launch; no shell
environment setup is needed. An explicit `SYNARA_ACCOUNT_URL` still overrides
that default. Saved account sessions retain their original issuer. The release
qualifies startup without inheriting the operator's account URL. The hosted API's
`REMOTE_BETA_ACCESS_ENABLED=true` setting opens beta enrollment to all authenticated
accounts, with host ownership, registered device proof and pairing consent still
required. Private deployments leave it unset/`false` and enroll selected users.

Remote .15 restores GitHub alongside Google, Apple and email sign-in. GitHub is
configured in the hosted WorkOS Production environment. The provider configuration
and Chromium sign-in UI tests pass; the real production GitHub consent/callback
has not been verified. Remote also
enables the profile/usage sync path without an operator flag; an explicit
`SYNARA_ACCOUNT_PROFILE_SYNC=0` still disables it. Stable was blocked at that
release; its later profile promotion is described in the
[profiles trial guide](../apps/profiles/README.md). Generic builds retain their
existing opt-in. Product analytics were separate and off by default in Remote
.15; the later Remote default is described under [Diagnostics](#diagnostics).

Remote .15 retries temporary enrollment refusals without permanently disabling the host or revoking approved devices. Opening a populated remote home no longer constructs an empty chat ID. An update cannot distinguish a previously revoked pairing from deliberate revocation: pair that device normally again if needed; never restore trust by editing the database. The Remote updater prepares downloads in the background and installs only through its normal restart action.

Remote .16 extends that recovery to temporary proof rejection and API/proxy failures. Ownership denials close admission immediately, but only repeated denials spanning five minutes permanently retire local trust. A successful authorization snapshot resets that confirmation window. Source-launched Remote uses a separate development bundle identity; installed identities, homes and feeds are unchanged.

Signing out preserves that local database. Signing in as another account on the
same installation does not create a separate local history: the account profile
and saved Inbox stay account-scoped, but usage sync backfills the installation's
history for the newly signed-in account. Per-account local conversation ownership
is not implemented; do not use account switching as local history isolation.

## Diagnostics

Synara Remote shares usage and diagnostics by default: technical-only diagnostic
events (fixed crash/error categories, numeric frames, release health and fixed
health counts for projects and active threads) and product events such as daily
activity, feature use, connection, pairing and turn outcomes with a fixed failure
category. **Share usage and diagnostics** in Settings → General → Privacy turns
both off and clears unsent events. Chats, prompts, replies, files, credentials,
log excerpts and raw memory are never part of telemetry, and no flavor uploads
raw crash dumps. Product identifiers are random per installation and unrelated to
login or billing. Remote is the only app that sends release diagnostics; Stable
sends none. See [diagnostics.md](diagnostics.md) for exactly what is collected,
what usage counters exclude, and how the Cloudflare ingest works.
