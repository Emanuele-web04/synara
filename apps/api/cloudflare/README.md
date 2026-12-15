# Account API on Cloudflare

The trial uses `synara-account-api-trial` in the Synara Orgs account
`56e5b3e566be2fc8ade9b7d0eadf5e35`. Its deployed trial origin is
`https://synara-account-api-trial.synara-orgs.workers.dev`. Live startup and hosted
profile privacy checks passed on 2026-09-29; real login and private-profile
creation from the isolated app are also verified.
See [qualification evidence](../../../docs/implementation/cloudflare-profiles/READINESS.md).

A Worker routes to one Cloudflare Container running the existing API Dockerfile.
PostgreSQL remains on Supabase; WorkOS remains the identity provider. Container
disk is disposable and stores no account state. The single named instance keeps
the existing in-memory rate limiter shared across requests; process restarts
still reset its counters. It sleeps after 30 minutes idle, so the next request
can cold-start. Cleanup runs while the API process is awake and again at startup.
Before expanding this trial to multiple instances, address shared rate limiting
and concurrent startup migrations. Containers has separate runtime charges.

The Worker retries a `GET` or `HEAD` once when Cloudflare reports a retryable
Durable Object error or the Containers SDK reports a lost connection or a proxy
failure. It uses a fresh stub for the same named instance. After a proxy failure,
concurrent retries share a bounded port readiness check before forwarding.
Overload, upgrades and requests that can change account state use a single
attempt. If the proxy still fails, it returns the Account API's JSON `503` with
`Retry-After: 5` and records a fixed failure category in Workers Logs. Refresh
requests retain the distinct `refresh_not_attempted` response only when
readiness failed before forwarding.

## Prepare

1. Use the existing Supabase project `Synara` (`ubdkfrnaqfbdymgipddq`), as
   selected by the operator. Account migrations 0000–0015 were bootstrapped
   through MCP on 2026-09-28, with the Drizzle journal preserved. The existing
   advertising tables and Data API configuration must remain intact.
   Inbox migrations 0016–0017 were applied on 2026-10-07 with their original
   Drizzle hashes/timestamps and the same dedicated owner. RLS stays enabled
   with no grants to `anon` or `authenticated`.
   Verify the project's direct or session-pooler
   connection URL using the [database instructions](../README.md#supabase-postgresql-with-workos).
   Do not use a transaction pooler for startup migrations. Keep verified TLS.
   The verified trial session-pooler host is
   `aws-0-eu-central-1.pooler.supabase.com:5432`. Append both
   `sslmode=verify-full` and
   `sslrootcert=/app/apps/api/cloudflare/certs/supabase-root-2021.crt` to its URL.
   The Dockerfile copies this public CA with the API sources; see
   [certificate provenance](certs/README.md).
   A dedicated database role must own the account tables and Drizzle journal,
   have USAGE/CREATE on their schemas and CONNECT/CREATE on the database.
   Drizzle checks schema-creation permission even when the schema exists.
   Do not grant that role access to the advertising tables.
2. Enable WorkOS Magic Auth for email-code login. For desktop social login,
   register `http://127.0.0.1:*/callback` as an allowed redirect URI. This is a
   local native-app callback, not a callback on the public API origin. Do not
   enable the development identity provider.
3. Store `DATABASE_URL`, `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, and
   `API_SIGNING_KEY` as Worker secrets. The signing key must be a stable,
   base64url-encoded 32-byte Ed25519 seed, not a per-deploy value.
4. Authenticate Wrangler with write access to Workers, Containers/registry and
   Durable Objects in the Synara Orgs account. MCP authorization is separate from
   Wrangler deployment credentials.

From `apps/api`, `bunx wrangler secret put NAME` accepts a secret interactively.
Never put secret values in command arguments or tracked files. Public origins
are already set in `wrangler.jsonc`. The container forces production WorkOS mode,
port 8788 and one trusted proxy hop.

Optional Worker secrets are forwarded only by explicit name:
`API_SIGNING_KEY_PREVIOUS`, `WORKOS_IDENTITY_MAP`, `PROFILE_PROXY_SECRET`, and the existing `S3_*`
avatar configuration, plus `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`,
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_TUNNEL_DOMAIN`, `REMOTE_TEST_USER_IDS` and
`REMOTE_BETA_ACCESS_ENABLED`
for remote access. Configure the complete avatar set or leave all of it
unset; the API rejects a partial set. The deployed trial now has all five
required S3 settings as secrets and a bucket-scoped R2 token. Restart the API
Container after changing runtime storage settings; updating Worker secrets
alone does not reconfigure an already running API process. Confirm with an
authenticated upload.

For remote access, set all four `CLOUDFLARE_*` runtime bindings together, or
leave all four unset. A partial tunnel configuration prevents API startup.
The runtime API token must grant Tunnel Edit for the selected account and DNS
Edit for the selected zone; it is separate from Wrangler's deployment login.
It stays in Worker secrets and the API Container, never in the desktop app.
The trial deployment enables `REMOTE_BETA_ACCESS_ENABLED=true` for public beta
enrollment: every authenticated account can pair its own computers. Host ownership,
fresh organization membership, registered device proof, pairing approval, revocation
and rate limits remain enforced. This is not a subscription entitlement. Other
deployments default to closed enrollment; only literal `true`/`false` values are
accepted. To close the beta, set this variable to `false`, deploy and restart the
Container, then verify that an unlisted account is refused.

Worker deployment success alone does not qualify a changed enrollment policy.
Use a [managed container rollout](https://developers.cloudflare.com/containers/configuration/rollouts/)
to replace a warm instance when needed, preserving its image and resource limits;
verify rollout completion before probing a real account outside the old list.
The [rollout API](https://developers.cloudflare.com/api/resources/containers/subresources/applications/subresources/rollouts/methods/create/)
accepts `target_configuration.environment_variables` for the non-secret beta
flag. Keep credentials in Worker secrets and preserve any existing application
environment settings. Confirm both an authenticated grant and rejection of
anonymous/unregistered-device requests. Do not shorten `sleepAfter` to force an
idle shutdown or add a public restart endpoint.

For closed enrollment, set `REMOTE_TEST_USER_IDS` to the comma-separated WorkOS IDs
of enrolled test users; an empty list denies remote access. When its existing value is unavailable,
`REMOTE_TEST_ADDITIONAL_USER_IDS` appends explicitly approved WorkOS IDs without
replacing the primary secret. Remove a user's ID from both lists to revoke enrollment.
Restart the Container after
changing these bindings so the API loads them. See the
[remote setup checklist](../../../docs/implementation/cloudflare-remote/READINESS.md)
for DNS prerequisites and the two-Mac test. Forwarding these optional bindings
does not provision a tunnel or enroll anyone by itself.

For ActivityKit updates and ordinary completion alerts, configure all five optional secrets together:
`APNS_PRIVATE_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, and
`APNS_ENVIRONMENT` (`sandbox`, `production`, or `both`). Partial configuration fails API
startup. The private key is a P-256 PEM; keep it exclusively in Worker secrets.
For environment-restricted keys, retain the Sandbox pair above and add
`APNS_PRODUCTION_PRIVATE_KEY` plus `APNS_PRODUCTION_KEY_ID`. Both must be set
together; the Container forwards them to the API, which signs each registered
environment with its own key. `both` selects gateways; it cannot expand an
Apple key's permissions. A legacy key authorized by Apple for both environments
still works without these overrides.
The trial's `APNS_ENVIRONMENT` binding was changed from `sandbox` to `both` on
2026-10-15 after deploying compatible API code. A subsequent Container image
rollout (`6ff0b90a…`, Worker `73ec6657…`) completed and the live API returned
the expected unauthenticated 401. A separate, topic-specific Production key was
installed later that day through the two Production override secrets; the Sandbox
pair was preserved. Worker `7793d785…`, Container version 21, image `cee7fc90…`
now run the compatible sender. An APNs synthetic-token probe distinguishes the
valid Production signer (`BadDeviceToken`) from an invalid signature
(`InvalidProviderToken`). Actual Production/TestFlight device delivery remains
unqualified; deployment, startup and credential acceptance are not delivery proof.
Migration 0023 adds ordinary exact-turn completion destinations to the existing
private outbox; apply it before deploying the matching native client. It reuses
the same environment-specific keys and host reporter while keeping ActivityKit
and ordinary device tokens distinct. Review a private backup and the deployed
Drizzle journal before the additive schema update; preserve table ownership and
RLS. See [completion notification operations](../../../docs/cloudflare-remote.md#completion-notification-delivery).
Migration 0021 adds private activity subscriptions
and host snapshots; it was applied and its Drizzle journal verified on 2026-10-09.
For simultaneous development and TestFlight builds, deploy the compatible API
first, then set `APNS_ENVIRONMENT=both` and restart the Container. Each registration
still declares only `sandbox` or `production`; delivery uses that persisted value
to choose the matching Apple gateway. An older running process can retain its
Sandbox setting until restart. Secret installation alone does not prove Apple delivery. See the
[ActivityKit operations guide](../../../docs/cloudflare-remote.md#live-activity-push-delivery-development).

## Verify and deploy

From the repository root:

```sh
bun run --cwd apps/api typecheck
bun run --cwd apps/api test cloudflare/worker.test.ts
```

With Docker running, `bun run --cwd apps/api cf:deploy` builds the existing
Dockerfile for Cloudflare and deploys the Worker and Container. The build context
is the repository root. The dependency stage runs on the builder’s native
architecture, installs only the API’s production dependency graph, and selects
optional packages for the target CPU. The final image remains Linux amd64 on
Cloudflare. Account migrations execute before the API listens;
review pending migrations and the target database before the first deployment.

Alternatively, use the manual **Verify and deploy account API to Cloudflare**
GitHub Actions workflow. Pull requests touching the API trigger verification
without deployment secrets. The manual button becomes available only once the
workflow exists on the repository's default branch. With `deploy` unchecked,
it runs API tests, builds the Linux image and boots it against disposable
PostgreSQL. The smoke check reads a missing profile through the real API. Its
placeholder WorkOS configuration does not verify real login.

Restrict the GitHub environment `account-api-production` to `main` and store
`CLOUDFLARE_API_TOKEN` in that environment. Run the workflow from `main` with
`deploy` checked. Wrangler retains runtime variables configured in the
dashboard and absent from `wrangler.jsonc`, including Polar settings. Check
that the account and API origins declared in that file match the live Worker.
The workflow leaves existing credentials in place by default. For initial
provisioning or a planned update to the base credentials, also check
`bootstrap_secrets` and supply the matching values in the GitHub environment.

| GitHub secret                 | Destination                          |
| ----------------------------- | ------------------------------------ |
| `CLOUDFLARE_API_TOKEN`        | Cloudflare deployment authentication |
| `SYNARA_API_DATABASE_URL`     | Worker `DATABASE_URL`                |
| `SYNARA_API_WORKOS_API_KEY`   | Worker `WORKOS_API_KEY`              |
| `SYNARA_API_WORKOS_CLIENT_ID` | Worker `WORKOS_CLIENT_ID`            |
| `SYNARA_API_SIGNING_KEY`      | Worker `API_SIGNING_KEY`             |
| `SYNARA_PROFILE_PROXY_SECRET` | Both Workers' `PROFILE_PROXY_SECRET` |

The workflow must pass the container checks before its deployment job starts.
It never runs on an application release tag. It deploys the same checked-out
revision that was verified. After provisioning, confirm API readiness and
complete real login, private-profile, public-profile and revocation checks.
Then run **Deploy Profiles** with the verified API origin above.

During provisioning, install the same `PROFILE_PROXY_SECRET` for both Workers'
per-visitor public-profile rate limits. The separate **Deploy Profiles** workflow
reads its own `CLOUDFLARE_API_TOKEN` and `SYNARA_PROFILE_PROXY_SECRET` from
repository or organization secrets. Use a deployment token scoped to Profiles
there and keep the Account API token in `account-api-production`.
Direct/manual deployments may omit the proxy secret, in which case profile
reads share upstream per-IP rate limits. Follow the
[operator checklist](../../../docs/implementation/cloudflare-profiles/SETUP-IT.md)
to configure, deploy and test the whole trial.

## Artifact viewer

The dedicated `synara-artifacts` Worker handles anonymous reads at
`https://artifacts.trysynara.com/a/<uuid>`. It uses a [Cloudflare
route](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#interaction-with-routes)
on the existing proxied hostname. Leave that hostname and its custom domain
in place. The separate `/s/` sample continues to use the original Worker.
The viewer calls the account API through a service binding for each view.
It rejects writes, drops credentials and query strings, and returns a fresh
sandboxed page with no-store headers. Never cache snapshots or log URLs.

### Private artifact storage

Merging and tagging never deploy the account API. The workflow **Verify and
deploy account API to Cloudflare** can verify both viewer builds with all
deployment inputs off. Keep the existing hostname, route and publication IDs.
The API still enforces the stored Alto grant and deletion state in one joined
query on every view. The optional viewer binding fetches verified HTML directly
from R2. Legacy viewers and self-hosted links can read through the API.

1. **Prepare and back up.** Review [0029](../drizzle/0029_artifact_objects.sql)
   and test a consistent, encrypted Postgres backup in an isolated database.
   Record the publication counts below. Keep a recoverable record of subsequent
   updates, revocations and erasures. Before cutover establish and test a private
   backup of referenced object generations coordinated with the database snapshot.
   Continuously protect new generations after cutover, including replacements between snapshots.
   Keep the same retention and erasure policy across backups. A database backup
   alone cannot restore R2-only pages.
2. **Provision.** Create the Standard bucket `synara-artifacts-private` in the
   viewer account. Disable public access, r2.dev and custom domains. No lifecycle
   rule may expire live objects. Give the API a dedicated object read/write token
   scoped to that bucket only. Never reuse the public avatar bucket. Supply the
   following Worker secrets together via a secure bulk update, keeping values
   out of shell history, logs and Git. Leave `bootstrap_secrets` off.

   | Variable                        | Value                                                  |
   | ------------------------------- | ------------------------------------------------------ |
   | `ARTIFACT_R2_ENDPOINT`          | `https://<32-hex-account-id>.r2.cloudflarestorage.com` |
   | `ARTIFACT_R2_BUCKET`            | `synara-artifacts-private`                             |
   | `ARTIFACT_R2_ACCESS_KEY_ID`     | Bucket-scoped key ID                                   |
   | `ARTIFACT_R2_SECRET_ACCESS_KEY` | Corresponding secret                                   |
   | `ARTIFACT_R2_MODE`              | Start with `read`                                      |

3. **Deploy readers first.** On main select `deploy`, `deploy_artifacts` and
   `artifacts_r2`. This binds the viewer to the private bucket before the API
   starts. The old API ignores the new header. The new API applies migrations
   on startup. Reconfirm the binding on future viewer deploys. With
   `artifacts_r2` unchecked the API serves the complete page to the older viewer.
   Check a preexisting link, a signed-out browser and the separate /s/ sample.
4. **Copy.** Change the mode to `copy`, refresh the container configuration and
   confirm the previous instance has drained. SQL remains authoritative and
   covers missing or corrupt shadow objects. Every 30 seconds a running API
   instance claims up to eight snapshots. It uploads unique generations and
   reads each back before attaching it. Failed work retries after five minutes.
   While the container sleeps the queue is durable. Track progress with the
   aggregate queries below. Investigate stalled counts or storage warnings.
   Verify the viewer binding with a disposable publication and R2 read telemetry.
   Test replace at the same link, revoke, 404, republish at a different link
   and signed-out viewing. Never print customer URLs, keys or HTML.
5. **Cut over.** After verifying both backups and shadow copies, drain old
   writers and switch to `migrate`. Only this mode clears SQL bodies, after
   reading and checking the content again. New publications and updates are
   immediately readable from SQL while awaiting transfer. Allow roughly 16 pages
   per minute per active instance. Monitor queue growth, storage warnings, R2
   failures and 503s. An object key alone grants no read access. Revocation
   removes the publication immediately. Account erasure fences access first
   and removes publications in the background purge. Each removal queues
   cleanup in the same transaction. Replaced generations stay private for
   two minutes to finish in-flight reads. Failed deletes retry after five
   minutes. Unattached upload tickets expire after one hour. Recheck the
   same links and browser behavior after cutover.

```sql
SELECT count(*) AS total,
       count(*) FILTER (WHERE object_key IS NULL) AS sql_only,
       count(*) FILTER (WHERE object_key IS NOT NULL AND html IS NOT NULL) AS copied,
       count(*) FILTER (WHERE html IS NULL) AS r2_only
FROM artifact_publications;
SELECT count(*) AS tickets, count(*) FILTER (WHERE delete_after <= now()) AS due
FROM artifact_object_cleanup;
```

**Stop or roll back.** Set `read` to stop transfers while retaining both readers
and cleanup. During copy, redeploying the default viewer bypasses R2. After
cutover keep the bucket and API credentials available. Drain all copying and migrating
instances and wait for their in-flight sweeps to finish. Set `restore` and
verify that every live page has SQL HTML and zero
references remain. Restore validates R2-only bodies before detaching keys.
Keep cleanup running until all tickets drain, including expired uploads. Only
then remove the configuration or roll back to an older API. Keep migration 0029
in place. Never drop the table or recreate public UUIDs.

**Recovery.** Missing or corrupt R2-only bodies return 503. Stop transfers.
Recover the exact generation from the matching private backup and verify its
SHA-256 against the key. For database recovery, restore into isolation with
maintenance and public access disabled. Replay changes through the recovery
point including all later revocations and account deletions before enabling
traffic. Reconcile live keys against the private backup and cleanup tickets
before allowing any deletion. Never promote an older snapshot over newer
revocations. If a valid copy is unavailable keep the affected link closed.

For local verification use `bun run --cwd apps/api cf:artifacts --dry-run --env r2`
and repeat with `--env=""` for the default viewer.

## Verification limits

When changing identity environments, follow the
[WorkOS production migration guide](../../../docs/workos-production-migration.md).
Swapping the API key and client ID alone strands existing ownership records.
An imported email identity can initially have no upstream SSO photo. The API
retains its existing cached profile photo until a new upstream photo is available;
the user's explicit uploaded-avatar or placeholder choice remains authoritative.

`wrangler deploy --dry-run --containers-rollout=none` validates and bundles the
ingress Worker only. It does not build, run or publish the container. Full local
dry runs require Docker; the GitHub workflow is the alternative when Docker is
unavailable on the developer's machine. Mocked ingress tests do not verify live
Cloudflare startup, Supabase TLS or WorkOS authentication.

References: [Containers deployment](https://developers.cloudflare.com/containers/get-started/),
[runtime secrets](https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/).

## Previous-account compatibility

The migration retained old API traffic through `wrangler.legacy.jsonc`, which
streams requests to the new API and preserves client rate limits with a shared
`MIGRATION_PROXY_SECRET`. Keep that secret installed on both API Workers; it
is consumed at the ingress and is never forwarded into the Container. Normal
deployments use `wrangler.jsonc`, targeting Synara Orgs. The legacy config retains
the original Container class/image for recovery but does not route traffic to it.
Do not restore that API against the old avatar bucket after new writes begin.

The live deployment is configured through Wrangler. GitHub deployment secrets
have not yet been configured, so the Actions deployment path remains unverified.
