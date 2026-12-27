# @synara/api

The Synara account service: WorkOS AuthKit for identity, plus account/host
routes under `/api/v1`.

It is a **self-hosting-first, opt-in** component. Local desktop use works without
it; account features and managed Remote use need a configured deployment. The
account API itself runs only where an operator starts or deploys it.

## Off by default, and no secrets in this repo

- **No account API instance runs unless an operator starts one.** Execution
  hosts with Remote available, or with strict remote-policy checking enabled,
  perform bounded public deployment-policy reads described below. Those reads
  establish authorization policy; they do not sign in a user or send diagnostics.
- **With `IDENTITY_PROVIDER=workos` (the default), `WORKOS_API_KEY` and
  `WORKOS_CLIENT_ID` are required**; the dev provider needs neither and refuses
  to coexist with a real key.
- **The CLI is gated on `SYNARA_ACCOUNT_URL`.** `synara auth` (host linking)
  and `synara status` only talk to an account service when that variable (or
  `synara auth --account-url`) names one. Unset, `synara status` prints
  "account features are not configured" and the CLI never opens a socket to
  anything. Sign-in itself is app-only.
- **Identity login starts when the person chooses to sign in.** The app can
  fall back to the hosted account service in `packages/shared/src/account.ts`;
  set `SYNARA_ACCOUNT_URL` explicitly for an operator-managed deployment. Public
  Remote policy checks can precede login and remain independent of that login.
- **No credentials are committed.** Every secret is read from the environment at
  boot (see `src/config.ts`). `apps/api/.env` is gitignored; `.env.example`
  carries names and comments only, never values. Host and device tokens live on
  the operator's machine under `<synara home>/account-credentials.json` at mode
  `0600`, never in the repository.

<a id="polar--synara-pro-remote-subscriptions"></a>

## Polar / Synara Alto Remote subscriptions

Billing supports isolated sandbox and production environments and is **off by
default**. Production payments require a separate explicit interlock. This code
change does not activate production billing or paid remote-access enforcement.
The sandbox campaign configured for qualification is recorded below.

| Product decision  | Configuration                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Local use         | Free; local coding, local chats and local workspace access do not require Alto.                                          |
| Synara Alto       | All Remote functionality requires Alto. Local desktop use stays free. Remote still checks ownership and device approval. |
| Monthly           | USD 9.99, recurring monthly (`999` minor units).                                                                         |
| Annual            | USD 79.99, recurring annually (`7999` minor units).                                                                      |
| Tax               | Exclusive: applicable tax is added at checkout.                                                                          |
| Introductory code | 50% off the first monthly payment only; no annual discount or permanent reduced renewal price.                           |

The iPhone/iPad app remains a free companion for an existing Synara account.
On desktop, **Settings → Connections → View Alto plans** opens the existing
Subscription panel when checkout is available and the account has no paid
Remote access.
The same Connections screen has **Connect a device** for pairing once the host
allows it. Customers can start Polar checkout from desktop or the Synara pricing
site. The website verifies the email code before opening a checkout for that
account. Only the exact checkout success origin can call the web checkout
routes, and the site receives the Polar redirect without an account token.
A subscription never authorizes a host or device by itself, revokes a pairing,
or deletes chat history. `POLAR_REMOTE_ACCESS_ENFORCED` is a separate, strict
boolean and defaults to `false`; enabling it requires configured billing and
applies the paid-access check to remote operations. Keep it off during this
preparation. Billing refusals must remain distinct from ownership refusals such
as `not_host_owner`. With paid enforcement off, the existing beta/test-user
rollout controls remote admission. With it on, the commercial gate takes
precedence: neither beta access nor a test-user allowlist bypasses the paid
check. Ownership, organization membership and device approval still apply.

`POLAR_PROFILE_ACCESS_ENFORCED` gates public profiles the same way and is
independent of the remote switch (also strict, `false` by default, and requires
configured billing). With it on, turning a profile public needs a fresh Alto
check (`403 subscription_required` otherwise), and `GET /profiles/:handle`
answers `404 profile_not_found` — the same as a private profile — when the
owner's stored entitlement is missing, revoked, or more than 24 hours past its
period end (the grace keeps paying subscribers' pages up while a renewal webhook
lands; revocations still apply at once). The page read never calls
Polar: it uses the ledger that webhooks and signed-in reconciles keep current,
so a lapsed subscription hides the page without changing the owner's stored
visibility, and resubscribing restores it. `GET /profiles` applies the same
rules to every public profile and returns handles only, for the profiles sitemap;
it answers 404 unless the caller sends `PROFILE_PROXY_SECRET`. Private profiles
(including the onboarding handle setup) never need a subscription.

### Billing status and host polling

Settings uses `GET /api/v1/billing/status` for current plan prices and account
state. Background desktop checks send `?view=entitlement` on the same authenticated
route. This view refreshes customer state without requesting the price catalog.
It returns the same schema with empty `plans` and `canCheckout: false`. Older
servers ignore the query. Checkout always verifies current prices independently.

Overlapping full status reads can share the in-flight product lookup. A
customer refresh can serve multiple callers for that account only if they
join before its provider request starts. A pending webhook or checkout keeps
reconciliations separate. The authorization lease and offline grace are unchanged.

Each eligible host watch poll reads ordinary turns and encrypted preview
recipients in a single PostgreSQL snapshot. The statement is prepared per
connection. Keep using the direct or session pooler connection described
below. No watch result is cached. Host authentication, membership checks,
commercial access, polling intervals and delivery checks remain in force.

### Execution-host policy and manual paid rollout

Alto covers all official Remote ingress, including managed tunnels, LAN/Tailscale,
SSH forwarding, HTTP/file access, WebSocket sessions and remote UI frames.
Desktop-managed SSH hosts never contact the account API, so the controller enforces
Alto for them through `GET /v1/remote/entitlement` before every SSH dial and every
60 seconds while connected (ADR 0017). A
local-network address, a browser cookie, a legacy pairing or an untagged session
is not an exemption. Free local desktop admission requires positive local proof:
the current private startup capability on a loopback-bound desktop process with
no public URL. Keep that capability private; an IP address or owner role alone
does not establish a local session. Account access, computer lists, saved history,
billing management, export and revocation/cleanup remain available without Alto.

The execution host reads the account API's public `GET /api/v1/instance` policy
with `no-store`, independently of login. Its persistent hint is scoped to that
exact account authority and survives logout and host unlink. A policy for a
different authority cannot clear a known paid policy. Policy discovery never
proves that the current user has paid; a fresh authenticated authorization lease
must establish that separately. Every authenticated host authorization snapshot
carries the same `remoteBillingEnforced` flag; the host adopts it as a policy read
(a `false` requested before a newer `true` is discarded), so a linked host with
snapshots flowing makes no `/instance` reads. Otherwise the host reads it every
fifteen seconds (jittered shorter) while a remote session or legacy remote socket
is open, once at startup, and before any decision the policy can change whenever
the last read is older than fifteen seconds. A loopback server without an auth
token keeps the fifteen-second cadence, because the policy decides each of its
unauthenticated local requests.

On Cloudflare the `/instance` body is answered by the Durable Object from the
last `200` the running API process returned, without a request to the container.
It is kept per runtime-configuration fingerprint and dropped whenever the
container starts, so it is exactly as fresh as the process it describes.

| Setting                                 | Runs on               | Default and rollout use                                                                                                                                                                                                                                                                                                           |
| --------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNARA_ACCOUNT_URL`                    | Remote execution host | Set explicitly to the canonical account API origin for the actual Remote deployment. Match the intended account/host authority; do not copy a trial URL or infer it from a generic UI fallback.                                                                                                                                   |
| `SYNARA_ACCOUNT_ISSUER`                 | Remote execution host | Unset by default. Set to the API issuer (`<origin>/api/v1`, the API's `API_PUBLIC_URL`) only when `SYNARA_ACCOUNT_URL` is a new address for a service that kept an older issuer. Sign-ins then store the issuer's origin, so existing credentials, host links and pairings stay valid, while requests go to `SYNARA_ACCOUNT_URL`. |
| `SYNARA_REMOTE_BILLING_POLICY_REQUIRED` | Remote execution host | `false` during current preparation. Set to `true` only as part of the approved manual paid rollout. It requires fresh policy proof before admitting unverified Remote sessions, even before login.                                                                                                                                |
| `POLAR_REMOTE_ACCESS_ENFORCED`          | Account API           | `false` now. The future paid rollout sets it to `true` with configured billing; beta/test enrollment cannot override it.                                                                                                                                                                                                          |
| `POLAR_PROFILE_ACCESS_ENFORCED`         | Account API           | `false` by default. `true` (with configured billing) makes public profiles an Alto feature: publishing needs a fresh check and pages of owners without stored access answer 404.                                                                                                                                                  |
| `POLAR_PRODUCTION_PAYMENTS_ENABLED`     | Account API           | `false` now. Production billing separately requires explicit `true`, production credentials, expected catalog and approved return origins.                                                                                                                                                                                        |

With strict host policy enabled, an unknown policy or first-read outage holds
Remote closed while positive local desktop use remains available. A verified
OFF policy lasts at most 60 seconds; an outage, an older response without the
field, clock rollback, logout or unlink cannot refresh it. Once ON is known,
logout/unlink is not an escape from enforcement. Only a previously verified
positive paid lease can retain its bounded outage grace. An OFF/unknown lease
is paused immediately on an unverified paid cutover, and an explicit
`subscription_required` response pauses Remote without revoking device trust.

Before a manual paid rollout, verify the exact build against the chosen account
API authority: known ON survives actual logout, unlink and restart; a held old
OFF reply cannot undo newer authenticated ON evidence; OFF/unknown-to-paid
cutover cannot reuse a free lease; expired paid leases pause Remote and fresh
paid proof restores the same credential. Check LAN/SSH, bearer/cookie/ticket,
HTTP/files, WebSocket/frame paths, and that positive local desktop use and
account/export/cleanup stay available. Keep all enforcement flags off until this
rollout is deliberately approved. This documentation changes no runtime setting.

### Configure an isolated environment

1. Use separate Polar organizations, credentials, webhook secrets and account
   PostgreSQL databases for sandbox and production. Use the
   [Polar sandbox](https://sandbox.polar.sh) for qualification, test payment
   details and deliverable aliases of a mailbox you control; Polar rejects
   reserved `example.com` fixtures. Never connect sandbox tests to a production
   account database.
2. Create monthly and annual subscription products with one fixed price each,
   recurring once per month/year. Attach the same Feature Flag benefit to both.
   Configure each price explicitly as tax-exclusive rather than inheriting
   location-based tax behavior, and do not configure a trial for these paid
   products. Polar's [tax behavior documentation](https://polar.sh/docs/features/tax-inclusive-pricing)
   describes the difference. The API reads catalog prices; clients never choose
   an amount, product, customer or return destination.
3. Supply the `POLAR_*` variables in `.env.example` through a protected
   operator-managed file outside the repository. Set `POLAR_BILLING_ENABLED=true`
   and choose `POLAR_ENVIRONMENT=sandbox` or `production` explicitly. Production
   additionally requires `POLAR_PRODUCTION_PAYMENTS_ENABLED=true` and all four
   expected-catalog values: `POLAR_EXPECTED_CURRENCY=USD`,
   `POLAR_EXPECTED_MONTHLY_AMOUNT_MINOR=999`,
   `POLAR_EXPECTED_YEARLY_AMOUNT_MINOR=7999` and
   `POLAR_EXPECTED_TAX_BEHAVIOR=exclusive`. The same complete expected-catalog
   set is optional in sandbox. Catalog validation rejects mismatches; updating
   a dashboard price is not permission to charge another amount.
4. Production requires a nonempty `POLAR_RETURN_ORIGINS` comma-separated list
   of exact operator-controlled HTTPS origins. Entries contain no credentials,
   non-default ports, paths, query strings or fragments. Both
   `POLAR_CHECKOUT_SUCCESS_URL` and `POLAR_PORTAL_RETURN_URL` must use an origin
   from that list. Sandbox additionally permits HTTP loopback return URLs on
   `localhost`, `127.0.0.1` or `[::1]`, including isolated development ports.
   Return URLs cannot contain credentials or fragments. The API and desktop
   reject cross-environment vendor redirects: sandbox uses
   `https://sandbox.polar.sh`, production uses `https://polar.sh`.
5. The runtime token needs only `products:read`, `customers:read`,
   `subscriptions:read`, `subscriptions:write`, `checkouts:read`,
   `checkouts:write` and `customer_sessions:write`. Renewal cancellation needs
   subscription write. Campaign administration and refunds stay outside the
   runtime token; do not add discount/refund write scopes to it.
6. Enable the desktop panel separately with `VITE_SYNARA_BILLING_ENABLED=1`.
   The legacy `VITE_SYNARA_BILLING_SANDBOX=1` flag is retained as an alias for
   panel visibility only. Neither build flag selects the billing environment
   or enables backend billing. Sign in to the intended account and open
   Settings → Profile → Subscription. Returning from checkout is not proof of
   payment; refreshing reads authoritative customer state.
   If Polar catalog reads fail or prices do not match, new checkout is disabled.
   Subscription status and portal access still work when Polar can verify the
   existing customer.

The additive `billing_environment` singleton binds the database to one provider
environment. Existing billing-account or webhook rows are stamped as sandbox;
an empty database atomically claims its first configured environment. Startup
initialization rejects a mismatch before vendor operations. Use a separate
production database; never clear or edit the stamp, commercial rows or checkout
fences to repurpose sandbox state. Back up the database and protected operator
configuration together, and preserve that pairing across restarts and restores.

### Monthly introductory campaign

The sandbox campaign `SYNARABETA50QA` was configured and exercised with a new
sandbox customer: 50%, Once, restricted to `Synara Desktop — Sandbox Monthly`,
with one redemption per customer. The first discounted payment succeeded with
`399` USD minor units before tax, `88` tax and `487` total (USD 3.99 + 0.88 = 4.87),
and the shared feature benefit was granted. The annual checkout kept its full
price without applying this campaign code. The official customer portal also confirmed a paid
`subscription_cycle` order for the same customer, subscription and monthly
product: `799` before tax, no discount, `176` tax and `975` total (USD 9.75). The
period advanced, and the final canceled customer state had no active
subscription or Remote-access benefit. In that introductory-campaign run, app
access at the exact renewal-payment instant was not sampled. A separate
failed-renewal run below verified app denial and recovery after the invoice
was paid. No production campaign is active. Configure any production counterpart
separately. IDs and redemption history do not transfer between environments.

| Polar campaign field             | Required value                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Type                             | Percentage (`percentage`).                                                                            |
| Percentage                       | 50% (`basis_points: 5000`).                                                                           |
| Duration                         | Once (`once`), not repeating or forever.                                                              |
| Products                         | Only that environment's monthly product ID; never the annual product or an unrestricted product list. |
| Code                             | `SYNARABETA50QA` in sandbox only; select a separate production campaign deliberately.                 |
| Maximum redemptions per customer | `1`.                                                                                                  |

For time-limited complimentary accounts, set the API container variable
`ALTO_COMPLIMENTARY_ACCESS` to the lowercase SHA-256 hex digest of the exact
verified WorkOS user ID (UTF-8, no newline), a colon and an ISO UTC expiry
including milliseconds. Keep the value out of Git. On Cloudflare, preserve
the other application environment variables during a managed rollout. Separate entries with commas without spaces. Append to preserve existing grants.
Remove just the matching entry to revoke one grant, or unset the variable to revoke all.

The server checks expiry on each access decision. Polar remains authoritative
for actual subscriptions. The grant creates no subscription or renewal and
blocks new Synara checkout attempts while active. Previously issued links
remain payable on Polar until they expire.

Polar supports one-time recurring discounts and product restrictions; see
[discounts](https://polar.sh/docs/features/discounts) and the
[discount API](https://polar.sh/docs/api-reference/discounts/update). Plan switching defaults to off. Set
`POLAR_PLAN_SWITCH_USER_ID` to one verified WorkOS user ID for a limited test.
Verify that authenticated `GET /api/v1/billing/status` returns the
`X-Synara-Plan-Switch: enabled` response header for the test account and
`disabled` for another account before creating a checkout. The header reports
eligibility for new sessions, not the contents of a previously issued link.
Set `POLAR_PLAN_SWITCH_ENABLED=true` to enable it for everyone. To roll back,
remove the user ID and set the flag to false. Already issued Polar links may
still offer both plans until they expire.

For enabled accounts, new sessions include both products, with the requested plan first. When a
customer returns through Synara and selects another plan, the API updates the
same open Polar session. It enables codes for monthly and clears discounts and
disables codes for annual. Polar's product restriction is essential because a
customer can also change the selection directly on the hosted page. The
original product and attempt stay bound through subscription metadata even
when the purchased plan changes. Existing single-product sessions cannot add a
plan and must expire or fail before switching. The [checkout API](https://polar.sh/docs/api-reference/checkouts/create-session)
provides `allow_discount_codes`; Synara does not accept client-selected discount
IDs or override the amount. No additional promo-code field is needed in Settings.

`once` limits the discount to one invoice. The per-customer redemption limit
limits repeat use, but does not establish an absolute lifetime-first-purchase
rule: Polar documents that a full refund frees that customer's redemption slot.
Do not promise stronger eligibility than has been implemented and qualified.
The sandbox orders above verify the observed rounding, itemized tax and
full-price following renewal for this subscription. Unpaid checkout tests also
refused an unknown code and a second redemption by the same customer. Annual
checkout kept its full price with no discount when a code was submitted; the
public update returned success while ignoring the code. Still qualify an
actually expired code and any nonzero payment-recovery grace period intended
for production. A displayed renewal price or advancing period alone is not a
paid renewal. Do not
generalize this evidence to the remaining cases.

### Durable checkout and access state

The verified account user ID becomes Polar's immutable external customer ID.
No browser-supplied email or arbitrary ID can select another customer's plan.
Status and redirect responses are private and uncached; desktop operations are
owner-only and fenced against account changes. The account PostgreSQL database
stores an additive billing ledger and durable webhook inbox with default-deny
RLS, separate from analytics and device trust. Webhooks are validated over the
original request body and acknowledged after durable storage; duplicate or late
events reconcile fresh Polar state instead of replaying an old entitlement.
A separate, non-overlapping billing worker drains pending events every 30
seconds; explicit status reads reconcile immediately. Provider outages leave
events retryable without holding up normal host/tunnel housekeeping. Remote
access checks use a bounded 30-second cache, bypass pending webhook work and
expired access leases, and do not convert provider failures into stale grants.
A grant checked within those 30 seconds, with an unexpired lease, no pending
webhook and no erasure request, is answered by one read-only statement; anything
else takes the locked path, which re-checks under the lock and reconciles with
Polar when the grant is not reusable. The window stays at 30 seconds because
the access policy refuses statuses older than 60 seconds, so a longer reuse
would answer `billing_unavailable` rather than save a Polar call.

Checkout creation commits a durable attempt ID and chosen product before sending
Polar a POST. A timeout is **uncertain**, not proof that no checkout was created.
Retries only read Polar until that attempt becomes visible; they never create a
second checkout because time passed or a list response was empty. Known open or
confirmed attempts resume the same session. Only a freshly verified failed or
expired session allows a replacement; successful payments wait for account-state
synchronization. Cached links are never accepted as proof of the current state.
Known sessions persist the Polar checkout ID and revalidate directly by ID;
older attempt-and-URL rows learn it during recovery. Attempts without an ID use
at most ten newest-first pages of 100 organization/product candidates, then
verify the exact account, attempt and product. An incomplete search never
authorizes a new checkout, and customer email never establishes identity.
A documented HTTP 422 schema rejection from checkout creation proves that no
session was created: only that exact attempt is cleared, allowing a corrected
retry. Network errors, timeouts and 5xx responses never clear an uncertain intent.

For an uncertain attempt that remains unresolved, inspect its matching
`synara_checkout_attempt_id` metadata and customer/product scope in Polar before
operator recovery. Do not erase the local fence or force another purchase merely
because a request timed out. If no conclusive vendor outcome is available, keep
the attempt blocked rather than risk charging the customer twice. Returning
from a checkout URL never grants access.

Access follows granted benefits, including any configured payment-recovery
grace period, rather than assuming every non-active subscription is revoked.
Cancel-at-period-end preserves the remaining paid period. Refund and subscription
termination are separate operations; verify both and their effects on benefits.
Account deletion records an access tombstone immediately and retries stopping
renewals before deleting the external identity. An uncertain started purchase
also remains fenced during erasure until its outcome can be reconciled; an
empty provider search is insufficient proof that payment cannot still complete.

### Receiver, monitoring and restart runbook

- Deploy `POST /api/v1/billing/webhook` on a stable HTTPS receiver under an
  operator-controlled hostname. No particular Synara domain is required. Register
  `customer.state_changed` in Polar using the Raw delivery format and the matching
  environment's signing secret. Use the final destination URL without redirects;
  preserve the original request body and signature headers through the proxy.
  [Polar webhook setup](https://polar.sh/docs/integrate/webhooks/endpoints)
  describes endpoint registration. A temporary development forwarder is suitable
  for an isolated test, not a substitute for the persistent receiver. Expose only
  that receiver when forwarding locally, never the dev identity provider.
- Run the account API as a supervised process against its persistent database.
  `bun run --cwd apps/api start` runs migrations before serving and starts the
  billing worker immediately. Configure the supervisor to restart after failure
  and preserve the same environment, organization, database and secret file.
  Graceful shutdown waits for in-flight billing maintenance. After restart,
  verify API readiness, pending-inbox progress and a fresh test-account status;
  do not declare recovery solely because the process exists.
- Cloudflare Container deployments forward Polar settings through an explicit
  allowlist. The Worker keeps only a private hash of the effective runtime
  configuration; a changed or unknown warm process must stop gracefully and
  become ready with the new configuration before requests are forwarded.
  Handover/startup failures return retryable 503 without exposing bindings.
  Verify the intended Worker, container image and loaded policy together;
  deployment success alone is not proof that the paid rollout is active.
- Monitor receiver availability and latency, signature refusals, Polar delivery
  failures, worker reconciliation warnings and the count/age of inbox rows with
  `handled_at IS NULL`. Alert on sustained failures or a growing/aged queue;
  the 30-second interval is not a guaranteed maximum reconciliation latency.
  Log event IDs and bounded operational outcomes, never tokens, checkout links,
  raw payment bodies, customer emails or account content.
- Use Polar's delivery dashboard to investigate and retry failed deliveries.
  [Polar delivery guidance](https://polar.sh/docs/integrate/webhooks/delivery)
  documents retries, request timeouts and automatic endpoint disabling after
  repeated failures. Repair reachability/signature configuration before manually
  re-enabling a disabled endpoint. Let the durable inbox and fresh provider state
  handle duplicates; do not mark pending rows handled or clear purchase fences
  as an operational shortcut.
- For a database restore, restore the matching environment's protected config,
  keep customer traffic disabled until migrations and the environment stamp pass,
  then reconcile pending deliveries and affected accounts before reopening it.
  A deliberate maintenance pause must have an operator decision for remote-access
  availability; silently bypassing the paid gate is not a recovery mechanism.

### Sandbox qualification and production launch state

The sandbox receipts below predate the USD 9.99 monthly launch price.

| Case                                | Observed sandbox evidence                                                                                                                                                                                                                                                                                                                                                                                                    | Still required before launch                                                                                                                                                                                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Monthly and annual purchase         | Paid monthly and annual orders use USD 7.99/month and 79.99/year, with tax added. A fresh purchase through the desktop panel reached the configured return URL and reconciled access. Reopening an unpaid attempt reused the same checkout.                                                                                                                                                                                  | Repeat a fresh sandbox checkout at USD 9.99/month. Configure and verify the production catalog and merchant account separately.                                                                                                                                    |
| Introductory monthly code           | First charge `399 + 88 = 487`, followed by a paid full-price renewal `799 + 176 = 975` without the discount. Unknown and already-used codes were refused; annual checkout retained its full price.                                                                                                                                                                                                                           | Exercise an actually expired campaign; an unknown or already-used code is a different case.                                                                                                                                                                        |
| Renewal and payment recovery        | Real failed renewal invoices produced `past_due`, removed the benefit and denied app access. Restoring a saved test payment method paid the same invoice and restored access. Access was observed restored within 20.06 seconds in one run; this sampled upper bound is not a latency guarantee.                                                                                                                             | Verify any nonzero payment-recovery grace period chosen for production. The sandbox vendor withdrew the benefit on failure; no nonzero grace period was exercised.                                                                                                 |
| Cancellation, refund and chargeback | Period-end cancellation retained paid access; accelerated future expiry then removed the benefit and denied remote access without creating another invoice. Earlier sandbox evidence distinguishes an annual refund, which retained the subscription benefit, from explicit revocation, which removed it.                                                                                                                    | Exercise the chosen production refund/dispute policy; a refund alone does not stop renewal. No real dispute or live payment was induced.                                                                                                                           |
| Webhook delivery                    | A real Polar-signed event reached an isolated local receiver through a temporary forwarder and reconciled access. Controlled invalid/stale signatures were refused; replay was stored once. The forwarder and endpoint were removed afterward.                                                                                                                                                                               | Verify the persistent hosted receiver, delivery monitoring and recovery under hosted outage.                                                                                                                                                                       |
| Restart and provider downtime       | Local integration tests cover the persisted uncertain checkout fence, inbox restart/retry and provider failure without stale grants.                                                                                                                                                                                                                                                                                         | Hosted warm-container handover, rollback and failed startup remain unverified. Local container probes and a successful deployment do not establish these outcomes.                                                                                                 |
| Identity and erasure                | Two isolated accounts kept separate vendor customers and access; a paid second account could not redeem the first account's valid pairing code. Shipping erasure stopped the test subscription's renewal before deleting its fake identity, retained the billing tombstone and refused the old session.                                                                                                                      | Verify the production identity adapter and hosted cleanup timer. The test called shipping maintenance explicitly because the isolated runner omitted its timer; uncertain-checkout erasure remains locally integration-tested.                                     |
| Native companion and recovery       | Signed QA iPhone and iPad simulators paired with the real host, retained pairing after relaunch, and opened local Terms/Privacy from onboarding and Settings. A real failed renewal closed an existing host connection after about 32 seconds in one observation. Both displayed the billing guidance text and automatically reconnected after payment, retaining the same device trust without a new QR, login or approval. | Verify signed physical-device recovery and actual APNs delivery. The native turn-recovery card was compiled and reviewed; its presentation was not exercised in a live conversation. Simulator permission and local push injection do not establish APNs delivery. |
| Product boundary                    | After account erasure, the existing local project remained listable and its file readable/downloadable with identical bytes. Account and legal screens remained accessible while remote admission was denied.                                                                                                                                                                                                                | Extend the local-file check to chat history/full export and packaged desktop. Verify persistent authority policy, logout/unlink and old-OFF cutover on the intended deployed policy.                                                                               |

These checks used the shipping billing paths with real Polar sandbox transactions,
an isolated PostgreSQL copy and a local fake identity provider. App-hosted
XCTest targets compiled but were not executed; the external simulator device set
was used for the native runtime checks. These checks do not establish real WorkOS
login, packaged production desktop behavior, signed physical
hardware or hosted Cloudflare handover. No production payment or enforcement was
activated. A missing credential, device or infrastructure permission is an
unverified case, not a passing test.

For sandbox renewal qualification, Polar's public subscription update accepts a
future `current_billing_period_end` for an existing isolated test subscription.
Keep its account, product and price unchanged, then require the paid renewal
order as well as the new period. Polar may defer invoicing while its grace
window runs. Restore cancellation afterward and verify the resulting state.
Issue refunds from the sandbox merchant dashboard; the runtime token has no
refund permissions. Record failed or pending cases instead of treating local
unit tests or historic sandbox receipts as production qualification.

Prepare two Polar Production products with **Draft** visibility, one fixed
USD 9.99 monthly price and one fixed USD 79.99 annual price, with taxes added
to each. Attach the same configured Remote-access benefit to both and restrict
the introductory discount to the monthly product. Keep both products in Draft
and the production checkout and paid-access flags off during preparation.

Production activation remains pending the deployed receiver and monitoring,
merchant onboarding, qualification of the chosen products/campaign, and approved
commercial terms, refund/cancellation policy, support contact and privacy
disclosures. Remote enforcement remains off during preparation. The free
companion design is not a claim of an Apple payment exemption. This change
does not provision production credentials, payouts, a real payment or a paid
rollout.

## Identity: WorkOS AuthKit behind an adapter seam

This service does not store users, passwords, or WorkOS sessions. WorkOS owns
those. Synara does own an Ed25519 API signing key supplied at boot for host
grants; only its public keys are served from
`GET /api/v1/keys/jwks`. The database holds the additive host/account registry
(`hosts`, legacy `host_tokens`, `devices`, link challenges and revocations)
plus Synara-owned profiles.

The domain never talks to WorkOS directly: routes depend on the identity and
registry interfaces in `src/identity/interfaces.ts`. WorkOS implements user
verification and membership grants; the database-backed host/device/key and
revocation modules are provider-independent and wired alongside the retained
legacy host-token adapters in `src/identity/index.ts`.

### Two ways in

The app offers email OTP in-app and SSO through the browser, and this service
backs both:

- **Email OTP** — `POST /api/v1/auth/otp/send` asks WorkOS to email a 6-digit
  Magic Auth code; `POST /api/v1/auth/otp/authenticate` redeems it, signing up
  the user on first redemption. The proxy exists because the Magic Auth grant
  is a confidential-client grant: it requires the client secret, so the app
  cannot make the call itself. The code is **pass-through** at every step —
  read off the request, handed to WorkOS, and never written to the database, a
  log line, or an error message. `src/identity/workos.ts` deliberately uses a
  separate request helper for these calls, because the general one puts the
  upstream response body into the thrown error and WorkOS echoes offending
  fields. Send is limited to 2/min per client, redemption to 5/min, each on
  its own budget below the authorize route's 10/min. There is **no password
  auth**.
- **SSO** — "Continue with Google/Apple/GitHub" takes the authorization-code
  grant with PKCE and a loopback redirect, finishing on the WorkOS hosted
  page in a real browser — the only auth step that leaves the app. Every leg
  is proxied here: the authorize URL (`POST /api/v1/auth/authorize`), the
  code exchange (`POST /api/v1/auth/authorize/token`), and refresh
  (`POST /api/v1/auth/refresh`) — the client never talks to WorkOS, so a
  different identity backend is a server-side swap.

Both converge on the same token pair, so everything downstream — workspace
scoping, credential storage, refresh — is one code path.

In Synara production, a session expires after **7 days without a successful
refresh**. For example, an iPhone that goes a week without refreshing its session
will prompt for sign-in even if its paired Mac stays online. Access tokens last
5 minutes. Both values are configured in the production AuthKit application's
[session settings](https://workos.com/docs/authkit/sessions#configuring-sessions).

Refresh follows WorkOS's
[session-resilience contract](https://workos.com/docs/authkit/session-resilience):
refresh tokens rotate, a replay of the just-used token within 30 seconds returns
the same rotated pair, and a token whose exchange never reached WorkOS is still
valid. Presenting the same token again is therefore always the recovery, and
only a terminal refusal ends a session.

Refresh admission failures use `429 refresh_not_attempted` only when the refresh
token provably never reached the identity provider: this API's own per-IP limiter
(`Retry-After: 60`), or the Cloudflare Worker when the API process could not be
configured or started before the request was forwarded (`Retry-After: 5`). A
failure after forwarding stays the generic `503`, since its outcome is unknown.
Upstream `429 rate_limited`, timeouts, other unknown outcomes and lost API
responses remain distinct: they do not prove that a token was unused. Only
`401 unauthorized` from the refresh endpoint proves a terminal refusal. Before
returning the rotated pair, the API verifies the new access token and checks the
same local session-revocation and account-erasure records used by protected
routes. A session signed out locally receives `401` while provider delivery is
still pending. Identity
metadata or verification-key outages surface as server failures, so they do not
tell desktop clients to renew a valid session. Invalid or expired access tokens
still receive `401 unauthorized`.

The desktop renews access tokens for session failures. Authenticated permission
denials and device-proof failures pass through without rotating the session.
Billing stays bound to the captured account and workspace. Remote grants and
Host Secrets operations also verify the registered device identity before using
credentials or applying a result.

When a renewal fails without a terminal refusal, the desktop keeps its token pair
and retries the same refresh token under the credential-file lock. Each request
has a 26-second deadline. Up to three replays can start within 28 seconds of the
first request, with jittered backoff of 1s, 2s and 4s. This leaves time to replay
when the first response stalls after WorkOS rotates the token.
Transport errors, timeouts, `429` and `5xx` are retried that way; `refresh_not_attempted`
and other refusals are not. After a failed series, later renewals of that token
wait out a cooldown that starts at 5 seconds and doubles to a one-minute cap, so
background requests fail fast instead of each retrying. If that series failed
because the account service was unreachable, a rejection received during that
cooldown can trigger one early renewal. The failure reaches the
caller as itself, so account status reports an error rather than signing out.
Files written by older versions may carry a `refreshPendingTokenHash` marker;
it is ignored and dropped with the next rotation. Every way the desktop server
drops, distrusts or fails to renew a session writes one `[account] session <reason>`
log line (`refresh_rejected`, `workspace_refused`, `identity_fence`,
`status_unauthorized`, `refresh_failed`) with non-secret context only — HTTP
status, account error code, fence and field names, counts — and repeats of the
same line are suppressed for ten minutes.

The WorkOS adapter retries a transient refresh failure (`408`, `429`, `5xx`,
including its own timeouts and interrupted responses) with the exact same request,
backing off from 250ms and doubling to a 4-second cap with jitter. Every attempt
stays within a 25-second budget from the first, inside WorkOS's 30-second replay
grace; the configured grant timeout can shorten that budget, and the adapter
stops once the budget cannot fit another attempt. Revoked or expired grants
(`invalid_grant`) are not retried. OTP and PKCE grants retain their existing
behavior. Account-status failures are request-scoped RPC errors, so a temporary
renewal fault does not fail unrelated requests on the connection.

## Artifact publications

The [Artifacts pane](../../docs/core-concepts.md#artifacts) uses migration
`0028_artifact_publications` and the additive storage fields and cleanup queue in
`0029_artifact_objects`. Both tables have row-level security enabled. Each
publication keeps its UUID, owner, title and revision in Postgres. HTML stays
there by default. To enable private R2 storage, follow the [staged migration and
recovery procedure](cloudflare/README.md#private-artifact-storage) before
removing SQL bodies. After cutover, restore those bodies before downgrading
the API. Account erasure removes publications and queues object deletion.

| Route                                  | Access and effect                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /api/v1/artifacts/:artifactId`    | Owner session and fresh Alto verification. Publish or replace HTML, title and revision at the same random public URL.                             |
| `GET /api/v1/artifacts/:artifactId`    | Owner session. Return publication status without the document.                                                                                    |
| `DELETE /api/v1/artifacts/:artifactId` | Owner session, including after a lapse. Remove the snapshot and retire its public URL.                                                            |
| `GET /api/v1/a/:id`                    | Anonymous, read-only view. Missing, revoked or ineligible pages return 404. The stored Alto entitlement follows the public profile renewal grace. |

Synara’s hosted account API sets `ARTIFACT_PUBLIC_ORIGIN` to
`https://artifacts.trysynara.com`. It returns a share URL under `/a/<uuid>`
and returns the title and HTML as JSON by default. A viewer with the private
bucket binding negotiates an object reference with `x-synara-artifact-format: r2-v1`
after the same live authorization check. The [viewer
Worker](cloudflare/README.md#artifact-viewer) renders this data in a sandbox.
With no separate origin configured, a local instance renders the sandboxed
viewer at its own `/api/v1/a/<uuid>` URL. Keep that origin reachable by viewers.

The API limits each account to 100 simultaneous publications and 20 writes
per minute. Updating an existing link still works at the publication limit.
The 640 KiB document budget includes React. Only artifact PUT requests get a
larger JSON body allowance for escaping. Public reads have a separate budget
of 120 per minute per IP. Link removal and account erasure retire the snapshot.
Operators can take down a reported page by deleting the publication by its
public UUID after verifying the report. Preserve revocations during recovery.

## Hosts are account entities shared through organizations

### Private saved Inbox recaps

Signed-in computers in Stable and Remote save snapshots automatically with
`POST /api/v1/inbox/recaps/sync`. **Save privately** sends an immediate
`PUT /api/v1/inbox/recaps`. Both accept `{ sourceHostId, day, timezone, recap }`, where
`recap` is `StatsGetRecapResult` and the window runs from 04:00 on `day` to the
next 04:00 in the source IANA timezone. Project names are included in both paths.
The account's public profile never exposes saved recaps.

Every save, list, read, and delete requires a valid account session and live
membership of its active workspace. Saving also requires an owned or discoverable
source host in that workspace. The same user, workspace, source, day, and timezone
updates one saved snapshot. The service supplies `id`, `sourceHostName`, and
`savedAt`; request bodies retain the existing 64 KiB API limit.

`GET /api/v1/inbox/recaps?limit=20&cursor=…` returns `{ recaps, nextCursor }` in
descending save order, with limits from 1 to 50 and an opaque continuation cursor.
`GET /api/v1/inbox/recaps/:id` reads a snapshot and
`DELETE /api/v1/inbox/recaps/:id` deletes it with a 204 response.
History is private to the user and workspace, served with `private, no-store`,
and protected by default-deny RLS for non-owner database roles. The API's WorkOS
authorization remains authoritative; Supabase client roles receive no policies.

History persists independently of host or device registrations. Signing in to
the same account and workspace restores saves after a phone reset and while all
source computers are offline. Removing a host does not delete its saved recaps.
Deleting a recap prevents automatic re-creation. An explicit save can restore it.
The API requires additive migrations `0016` and `0017`.

Ownership is keyed on **`hosts.owner_user_id`**. Every user
gets a personal organization the first time they use the service — provisioned
lazily, named `Personal — <email>` — so there is no "personal account" concept
separate from a workspace. Teams later are the same organization with more
members: an invite, not a migration.

- Owners can manage and reach their hosts across their active workspace
  context. A non-owner can see/use a host only when it is discoverable and
  both users are members of `hosts.owner_org_id`.
- `hosts.registered_by_user_id` records who ran the registration. It is an
  audit trail only and is never consulted for access — otherwise someone who
  left an organization would keep reaching the hosts they happened to register.
- The unique index remains `(owner_org_id, environment_id)` for additive
  compatibility, while keypair link completion unlinks every other row for
  the same environment id so one machine has only one live account link.

WorkOS mints sign-in tokens **without** an `org_id` claim, so the first call
after a sign-in is always refused with `403 organization_required`. That
response carries the caller's organizations, and the client refreshes with
`organization_id` to obtain a scoped token before retrying. The same 403
answers a token naming an organization the caller has since left, which is what
makes a revoked membership take effect without anything being purged.

Membership lists are cached per process for 60 seconds, so a burst of requests
costs one round trip while an added or removed member still takes effect on its
own. The WorkOS user behind a session is cached the same way, and read once per
request. Routine requests (`/me`, host listing, usage push and summary, member count)
accept both caches, and the read-only watch poll (`GET /hosts/:id/live-activities`)
accepts the membership cache. When WorkOS is healthy, membership or user
changes reach these routes within 60 seconds. `GET /hosts/:id/authorization`
reads membership live on every poll, because the host pauses itself on its
`ownerInOrg` answer. When a WorkOS user lookup fails with anything but a 404, a
routine request can reuse the last known user for up to 10 minutes while the
membership check still passes. A 404 during a cache lookup invalidates the user
and any pending shared lookup. Concurrent cold lookups for one user share one
call, and entries past that window are pruned. Creating a personal workspace
requires a live user lookup. Routes that require fresh organization authorization
(including profile and workspace writes, host linking and grants, pairing,
tunnels, and host publication) resolve membership live and fetch the user live
for bearer sessions. Every signed-in request checks the durable account deletion
fence first.

## What WorkOS owning identity means in practice

- **Sign-in methods are dashboard toggles, not env vars.** Magic Auth (email
  OTP), Google, GitHub, Microsoft and the rest are enabled per-application in
  the WorkOS dashboard. There are no OAuth client ids or secrets to register
  here, and no provider pairs in the environment. The OTP routes above will
  fail against an application that has Magic Auth switched off, which is a
  dashboard change rather than a deploy.
- **Email verification is WorkOS's decision, not ours.** Redeeming an OTP
  implicitly verifies the address, so the challenge should not fire on the
  OTP path — if WorkOS answers `email_verification_required` anyway, the
  service classifies it into a terse 403 telling the user to sign in with an
  emailed code instead. There is no in-app challenge flow.
- **Email delivery is WorkOS's.** OTP mail is sent by WorkOS, so there is no
  SMTP or Resend configuration.
- **There are two JWKS roles.** WorkOS's JWKS verifies user access tokens. The
  service also derives a stable Ed25519 key from `API_SIGNING_KEY`, serves its
  public JWK (plus `API_SIGNING_KEY_PREVIOUS` during rotation), and signs host
  host grants. WorkOS mode fails closed when this key is absent.
- **The issuer and JWKS URL are discovered, not guessed.** On its first token
  verification the service fetches WorkOS's OIDC metadata document at
  `{WORKOS_API_URL}/user_management/{WORKOS_CLIENT_ID}/.well-known/openid-configuration`
  and caches the `issuer` and `jwks_uri` it returns for the process lifetime.
  This matters: WorkOS scopes `iss` to the **environment's** client id
  (`https://api.workos.com/user_management/client_…`), which is _not_
  `WORKOS_CLIENT_ID` whenever your AuthKit application is not the environment
  default. Any locally derived issuer would reject every real token.
- **Discovery failure is fatal, by design.** Without a trusted issuer a token
  minted for some other tenancy could pass, so verification errors out naming
  the metadata URL rather than relaxing the check.
- **`WORKOS_ISSUER` / `WORKOS_JWKS_URL` are overrides.** Set them only for a
  custom auth domain or a stand-in that serves no metadata document; an
  explicit value always wins over discovery.

### Dashboard setup

1. Create an AuthKit application at <https://dashboard.workos.com>.
2. Under **Authentication**, enable the sign-in methods you want (Magic Auth
   for email codes; Google, Apple, and GitHub for SSO — Sign in with Apple
   additionally needs an Apple Developer Services ID and key configured on the
   WorkOS side).
3. Add `http://127.0.0.1:*/callback` to the allowed redirect URIs — the
   desktop PKCE flow redirects to a loopback listener on an ephemeral port
   (wildcard-port loopback redirects are allowed in all WorkOS environments).
4. Copy the API key and client id into `WORKOS_API_KEY` / `WORKOS_CLIENT_ID`.

## Quick start (local)

```sh
docker compose -f apps/api/docker-compose.yml up -d          # Postgres 18 on :5432
cp apps/api/.env.example apps/api/.env                       # then fill in the WorkOS keys
bun install
bun run --cwd apps/api dev                                   # http://localhost:8788
```

Migrations run automatically at boot (`runMigrations` in `src/index.ts`), so an
empty database is fine. To generate new SQL after a schema change, use
`bun run --cwd apps/api db:generate`; to apply without booting the server, use
`db:migrate`.

Then sign in from the Synara app (account menu), and from a server checkout:

```sh
SYNARA_ACCOUNT_URL=http://localhost:8788 bun run --cwd apps/server src/index.ts auth    # link this host
SYNARA_ACCOUNT_URL=http://localhost:8788 bun run --cwd apps/server src/index.ts status
```

## Developing without a WorkOS account

### The dev identity provider (recommended)

Set `IDENTITY_PROVIDER=dev` and the service swaps the whole identity seam for
an offline implementation — no WorkOS tenancy, no network, no extra process:

```sh
IDENTITY_PROVIDER=dev DATABASE_URL=postgres://synara:synara@localhost:5432/synara_accounts \
  ACCOUNT_BASE_URL=http://localhost:8788 API_PUBLIC_URL=http://localhost:8788/api/v1 \
  bun run --cwd apps/api dev
```

- Any email signs in. The 6-digit OTP code is **printed to the API's stdout**
  (`[dev-identity] OTP for you@example.com: 000001`) instead of emailed — type
  it into the app's sign-in dialog.
- SSO sign-ins self-approve as the dev user: the authorize page 302s straight
  back to the loopback listener, standing in for the browser hop.
- Users, organizations, and codes are in-memory and die with the process; the
  host registry and profiles still live in Postgres as usual.

It refuses to start — by design, with a process exit — when `NODE_ENV` is
`production` or when `WORKOS_API_KEY` is set: printing sign-in codes to stdout
is only acceptable on a machine where the operator at the terminal is the only
user, and a real WorkOS secret means the environment is meant to serve real
users. Internally it runs the same in-process double the test suite uses
behind the same WorkOS adapter that runs in production, so the code path you
exercise is the deployed one.

### The standalone stub (WorkOS env-wiring testing)

`scripts/fake-workos.ts` runs that same double as a standalone server, so the
full in-app sign-in flow works against a _normally configured_ API with no
WorkOS tenancy. SSO authorize requests self-approve as the dev user and OTP
codes print to the stub's stdout — which is what makes the flow headless.
Prefer this over `IDENTITY_PROVIDER=dev` when you specifically want to
exercise the env-var wiring of the WorkOS configuration itself.

```sh
bun run --cwd apps/api scripts/fake-workos.ts        # :8790
```

It prints the environment to point the API at:

```sh
export WORKOS_API_URL=http://127.0.0.1:8790
export WORKOS_API_KEY=fake
export WORKOS_CLIENT_ID=client_01FAKE
```

The stub serves the same OIDC metadata document real WorkOS does — including an
environment-scoped issuer that differs from the client id — so the discovery
path is exactly the one production takes, and neither `WORKOS_ISSUER` nor
`WORKOS_JWKS_URL` needs setting.

Start the API with those set, then sign in from the app as usual: SSO lands
straight back in the app, OTP codes print in the stub's terminal, and you end
up with a real credentials file (and, after `synara auth`, a registered host).

| Flag                 | Default         | Purpose                                                                                                     |
| -------------------- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| `--port`             | `8790`          | Listen port.                                                                                                |
| `--client-id`        | `client_01FAKE` | Client id to serve.                                                                                         |
| `--access-token-ttl` | `5m`            | Access-token lifetime. Set something like `30s` to exercise the refresh path.                               |
| `--organization`     | none            | Pre-create an organization the dev user joins. Repeatable — pass it twice to exercise the workspace picker. |

With no `--organization`, the dev user belongs to nothing and the API
provisions their personal organization lazily, which is the path a real
first-time sign-in takes. The stub mints sign-in tokens without an `org_id`
claim and honours `organization_id` on the refresh grant, exactly as WorkOS
does, so the 403-then-refresh dance is real here too.

The stub mints **single-use refresh tokens**, exactly as WorkOS does, so a
client that fails to persist a rotation is locked out here the same way it would
be in production. It is dev tooling only — nothing in `src/` imports it, and it
is never reachable from a deployed instance.

### Manual checklist against a real WorkOS tenancy

The stub verifies the shape of the flow, not WorkOS's behaviour. Before
trusting an instance against real WorkOS, confirm by hand:

1. **The loopback redirect URI is registered** in the dashboard
   (`http://127.0.0.1:*/callback`) — the SSO buttons error until it is.
2. "Continue with Google/Apple/GitHub" opens the provider page in the system
   browser and lands back in the app signed in; the email OTP dialog signs in
   with the code WorkOS mails.
3. `synara status` resolves your real name and email through `GET /me`.
4. A command run more than ~5 minutes after signing in still works — that is the
   refresh path, and the credentials file should hold a changed token pair
   afterwards.
5. Signing out of all sessions in the WorkOS dashboard makes the next refresh
   fail with a 4xx, and the CLI reports the session as expired rather than
   hanging or looping.
6. If you configured a custom auth domain, `WORKOS_ISSUER` matches it —
   otherwise every token is rejected. With no custom domain, leave it unset:
   discovery resolves the environment-scoped issuer, and a hand-written guess
   is the one thing that reliably breaks this.
7. **A refresh carrying `organization_id` yields a token with an `org_id`
   claim.** Everything about host access depends on it. Decode the stored
   access token after signing in and confirm the claim is there and matches
   the workspace you chose; without it every host route answers
   `organization_required` forever.
8. **The membership listing has the shape this service reads.**
   `GET /user_management/organization_memberships?user_id=…` must return
   `data[].organization_id` **and** `data[].organization_name`. The name is
   read inline rather than fetched per organization, so if a real tenancy omits
   it the workspace picker falls back to showing raw `org_…` ids.
9. Signing in as a brand-new user with no organizations provisions one, and the
   WorkOS dashboard shows both the organization and the membership afterwards.
   Two users must not end up sharing a personal organization.
10. **Real access tokens carry a `client_id` claim equal to `WORKOS_CLIENT_ID`.**
    Verification refuses any token whose `client_id` does not match, and refuses
    one that omits the claim — that check is what stops a token minted for a
    sibling AuthKit application in the same environment from being accepted, as
    one issuer and one JWKS are shared across all of them. Decode a real access
    token (jwt.io, or `synara status` plus the credentials file) and confirm the
    claim is present with the expected value. If a tenancy is configured with
    Resource Indicators the audience may arrive as `aud` instead, in which case
    this check needs widening before that tenancy can sign in at all.

## Environment variables

| Variable                                                                                          | Required     | Default                  | Purpose                                                                                                                                              |
| ------------------------------------------------------------------------------------------------- | ------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                    | yes          | —                        | Postgres connection string for the host registry.                                                                                                    |
| `WORKOS_API_KEY`                                                                                  | yes          | —                        | WorkOS secret key (`sk_…`). Server-side only.                                                                                                        |
| `WORKOS_CLIENT_ID`                                                                                | yes          | —                        | WorkOS AuthKit client id (`client_…`).                                                                                                               |
| `ACCOUNT_BASE_URL`                                                                                | yes          | —                        | Public origin of this instance.                                                                                                                      |
| `API_PUBLIC_URL`                                                                                  | yes          | —                        | Exact public API issuer used by host/device JWTs, e.g. `https://accounts.example.com/api/v1`.                                                        |
| `API_SIGNING_KEY`                                                                                 | WorkOS       | dev: ephemeral           | Base64url-encoded 32-byte Ed25519 seed for host grants.                                                                                              |
| `API_SIGNING_KEY_PREVIOUS`                                                                        | no           | —                        | Previous signing seed kept in public JWKS during rotation.                                                                                           |
| `REMOTE_TEST_USER_IDS`                                                                            | remote tests | empty denies             | Explicit test users; not a paid subscription entitlement.                                                                                            |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_TUNNEL_DOMAIN` | remote       | all or none              | API-only managed tunnel administration; see the remote operations guide.                                                                             |
| `PORT`                                                                                            | no           | `8788`                   | HTTP listen port.                                                                                                                                    |
| `WORKOS_API_URL`                                                                                  | no           | `https://api.workos.com` | WorkOS API origin. Override only to point at a stand-in.                                                                                             |
| `WORKOS_JWKS_URL`                                                                                 | no           | discovered (`jwks_uri`)  | Full JWKS URL. Override only to point at a stand-in.                                                                                                 |
| `WORKOS_ISSUER`                                                                                   | no           | discovered (`issuer`)    | Expected `iss` claim. Set only for a custom auth domain.                                                                                             |
| `IDENTITY_PROVIDER`                                                                               | no           | `workos`                 | `dev` selects the offline dev identity provider. Refused with `NODE_ENV=production` or a set `WORKOS_API_KEY`.                                       |
| `TRUSTED_PROXY_HOPS`                                                                              | no           | `0`                      | Proxies trusted to append to `x-forwarded-for`. `0` (no proxy) keys rate limits on the socket; Railway and similar TLS-terminating proxies need `1`. |
| `PROFILE_PROXY_SECRET`                                                                            | no           | unset                    | Shared secret from the profiles SSR deployment. A match keys rate limits on the forwarded viewer IP and unlocks the `GET /profiles` list.            |
| `TEST_DATABASE_URL`                                                                               | tests        | —                        | Database the Vitest suites use. Without it they skip.                                                                                                |

A missing required variable fails the boot with an explicit
`Missing required environment variables: …` rather than starting half-configured.

## Supabase PostgreSQL with WorkOS

Supabase is the selected PostgreSQL host for the remote MVP. WorkOS remains the
identity authority: login, organizations, sessions and refresh tokens continue
through the account API. Supabase only stores Synara's application data through
the existing `pg`/Drizzle connection. No Supabase Auth setup, WorkOS-to-Supabase
JWT integration, `supabase-js`, publishable key or service-role API key is needed.

1. The current trial uses the existing Synara project
   (`ubdkfrnaqfbdymgipddq`), alongside its advertising tables. Account migrations
   0000–0015 and their Drizzle journal were applied through MCP on 2026-09-28.
   For another existing project, first check for account-table name collisions
   (including historical tables such as `user` and `session`). Keep hosted data
   separate from disposable automated-test databases.
2. In the project's **Connect** dialog, copy the **Direct connection** URL when
   the API host supports IPv6. For an IPv4-only host, use the **Session pooler**
   URL (port `5432`). This is a persistent Bun service; transaction pooling
   (port `6543`) is not the setup qualified here. Copy the actual hostname and
   username from the dashboard; do not infer a pooler hostname from the region.
3. Set that URL as server-only `DATABASE_URL`, using the database password
   (URL-encoded), not a Supabase API key. Add `sslmode=verify-full`. If the
   certificate requires Supabase's project CA, download it from **Database
   Settings**, mount it on the API host and add `sslrootcert` with that absolute
   path. The existing PostgreSQL driver reads the CA file; do not disable
   certificate verification to fix a connection error. Do not reset the shared
   database password or change project-wide settings used by the sponsor service.
4. Keep this shared project's **Data API** enabled for the sponsor service.
   Account tables are accessed only through Synara's API. Their bootstrap
   revokes all table grants from `PUBLIC`, `anon`, `authenticated` and
   `service_role`, without changing advertising grants or schema defaults.
   Migration 0015 also enables RLS without client-facing policies. Apply the
   same explicit grant restrictions to future account tables on this shared
   project; do not add them to Realtime replication.
5. Use the same database-owner role for migrations and API runtime (the
   dashboard's `postgres` connection works). The API applies migrations before
   listening. RLS deliberately allows the table owner; a separate non-owner
   role with ordinary grants alone cannot serve the API. Never distribute this
   database credential to desktop, web or mobile clients.
6. Configure WorkOS and Cloudflare through the [remote setup guide](../../docs/implementation/cloudflare-remote/READINESS.md).
   After startup, inspect the tables with the Supabase plugin/SQL editor and
   verify login, profile creation, pairing, reconnect and revocation through
   Synara. Passing local PostgreSQL tests is not live Supabase qualification.

Example URL shapes (replace placeholders with the values from **Connect**):

```dotenv
# Direct connection, when the API host can reach IPv6:
DATABASE_URL=postgresql://postgres:URL_ENCODED_PASSWORD@db.PROJECT_REF.supabase.co:5432/postgres?sslmode=verify-full
# Session pooler: use the exact dashboard hostname, not this placeholder:
# DATABASE_URL=postgresql://postgres.PROJECT_REF:URL_ENCODED_PASSWORD@POOLER_HOST:5432/postgres?sslmode=verify-full
# If the selected endpoint needs the project's CA, append:
# &sslrootcert=/run/secrets/supabase-ca.crt
```

Keep this integration standard PostgreSQL so a future provider move transfers
the schema/data and connection configuration, rather than replacing login.
Provider references: [connections](https://supabase.com/docs/guides/database/connecting-to-postgres),
[SSL](https://supabase.com/docs/guides/platform/ssl-enforcement),
[Data API settings](https://supabase.com/docs/guides/api/securing-your-api),
[RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

Host polling keeps its authorization and notification cadence. Read-only polls
compare the last verified host identity, public key, generation and visibility
with the current database row. A match returns only the heartbeat. A mismatch
requires a full identity read. Every request still verifies the proof, and a
failed database check cannot authorize a request. Mutations retain the host
row lock. Authorization reads all three bounded revocation sources
in one statement, retaining pending-delivery precedence on equal timestamps and
requiring acknowledgements even beyond ordinary event retention. The
authorization snapshot reads the owner's membership live; the watch poll takes
it from the 60-second cache described above. Billing access projects only entitlement fields: a grant
reconciled within 30 seconds, with no pending webhook or erasure request, is
read in one statement with no transaction or write, and everything else keeps
the locked path with its deletion check, pending-webhook check and provider
freshness limit. Every signed-in (bearer-token) request checks the
revoked-session and erasure tombstones in one statement.
Measure PostgreSQL response bytes separately from the provider's billed egress:
local warm-connection measurements exclude connection setup, TLS/TCP overhead,
other routes and the production traffic mix.

## Deploying to Cloudflare

Synara's selected API host is Cloudflare Containers. The public profiles run in
a separate Cloudflare Worker; PostgreSQL stays on Supabase and identity stays on
WorkOS. Railway is not part of this deployment.

The existing Dockerfile runs TypeScript under Bun. The small ingress Worker in
`cloudflare/worker.ts` forwards to one container and replaces untrusted forwarded
IP headers with Cloudflare's caller address. The API retains its existing
transactions, rate limits, startup migrations and maintenance loop.

See [Cloudflare deployment](cloudflare/README.md) for secrets, build verification,
the manual GitHub Actions workflow and the final live checks. The checked-in
configuration targets a new trial service; it does not overwrite another Worker.

API hosting and database hosting are independent: use the selected
[Supabase database](#supabase-postgresql-with-workos) while the API runs on
Cloudflare. Other standard PostgreSQL hosts, including PlanetScale Postgres, remain
compatible alternatives. A hosted `DATABASE_URL` must verify TLS:

```
postgres://USER:PASSWORD@HOST/DATABASE?sslmode=verify-full
```

Use the provider's root certificate when its CA is not trusted by the runtime.
Migrations run on boot, so the first deploy provisions the schema with no extra
release step.

Other platforms work the same way: any host that can run `bun run start` with a
Postgres URL and a persistent public origin is enough. There is no filesystem
state — everything lives in Postgres.

## Request cost and measurement

Released desktops poll this API continuously, and the database plan bills by
egress, so the hot paths are built to make few round trips and to hold no
connection while a provider answers:

- **Read-only host polls** (`GET /hosts/:id/authorization`,
  `GET /hosts/:id/live-activities`) normally verify the host proof with one
  `SELECT`. A changed host needs a second read. `last_seen_at` is written at most once a minute. Every route that
  changes state, signs or issues something keeps the transaction and
  `FOR UPDATE` on the host row.
- **Authorization snapshot**: the live membership read and the revocation query
  run together. Billing is checked after ownership, so a host whose owner left
  never causes a provider call.
- **Billing reconcile**: the stored authorization is one read-only statement
  for 30 seconds. After that the provider is asked first, outside any
  transaction. Under the per-user lock, a refresh locks an existing ledger row
  directly and checks for erasure again. When the provider inputs still match,
  the lock query returns only a confirmation. A successful update returns
  just the stored expiry and uses its write values for the remaining fields.
  A missing row or erasure intent goes
  through initialization so the deletion fence is preserved. The snapshot is
  applied only if its inputs still match, otherwise the service re-evaluates
  access under the lock. Concurrent
  checks for one user queue in the process and share the result. Webhook
  flush, checkout, portal and erasure cleanup take the same queue; they still
  call the provider under the lock.
- **Automatic Inbox sync** locks the source for its ID and name and writes
  the recap without returning the payload. Explicit saves still return the saved recap.
- **Push delivery** omits host-only recipient proofs and skips encrypted previews
  for destinations that cannot use them. It reads membership and billing before the row transaction.
  Each read is used only within two seconds of its own answer; an older one
  (a slow sibling read, a wait for a connection) is made again inside the
  transaction. The send and its bookkeeping stay in the row-locked
  transaction.
- **Sweeps**: the five-second push sweep only looks for due deliveries;
  retention of expired activities runs with the 30-second maintenance sweep.
- **Pool**: a request waits at most 5 seconds for a connection and then fails
  as a retryable `500`; idle connections are kept 60 seconds with TCP
  keep-alive. No statement timeout is set.

`SYNARA_API_PERF=1` turns on request timing (off by default; on Cloudflare,
set it as a Worker variable, which restarts the container). Each response
then carries a `Server-Timing` header and the process logs one `[api-perf]`
JSON line a minute with, per route pattern and status class: count, latency
p50/p95/max, database round trips and time, pool wait, outbound calls by
provider, and bytes. Only route patterns, provider labels and numbers are
recorded. `dbResponseBytes` totals the PostgreSQL socket bytes read during
queries in the window, or is null when the counter is unavailable. Sort by this
field to find expensive routes. Compare representative windows at similar
traffic levels with [Shared Pooler Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress)
in Supabase Usage. HTTP bytes and PostgreSQL response bytes are separate, and
neither measures the organization's total billed egress.

`bun run scripts/measure-perf.ts public` times unauthenticated endpoints from
the caller's machine; `bun run scripts/measure-perf.ts tail` aggregates live
requests per route from `wrangler tail` (needs `wrangler login`). Both are
read-only.

### Usage statistics and index rollout

The account summary reads models, hours, days and environments in one grouped
query, plus a separate skill read. Public profiles skip environments and skills.
Only positive peak ties consult the previous day order. The 366-day cutoff
applies to the heatmap alone. Ingestion still replaces minutes atomically.

Migration 0030 keeps the optional user/minute index on populated installations.
Deploy the API first. Compare usage results, write latency (especially 1–4
minute replacements), read latency and plans on representative account sizes.
Check for other range queries and confirm that the six-column unique bucket
index is valid. Keep the optional index if there is a regression. With enough
space to rebuild it, an operator can retire it in a standalone session outside
a transaction and check plans and latency again.

```sql
DROP INDEX CONCURRENTLY IF EXISTS public.usage_model_stats_user_minute;
```

To roll back, first confirm the index is absent, then run separately and
verify the rebuilt index is valid before reverting the API.

```sql
CREATE INDEX CONCURRENTLY usage_model_stats_user_minute
  ON public.usage_model_stats (user_id, minute);
```

## Build and run

The server has **no bundle step**. It runs TypeScript directly under Bun, in
both development and production.

| Script  | What it does                                                       |
| ------- | ------------------------------------------------------------------ |
| `build` | Prints `no build step`. Kept so generic `bun run build` CI passes. |
| `start` | Runs the server from `src/index.ts`. There is no `dist/index.mjs`. |
| `dev`   | Same, with `--hot`.                                                |

**For packaging:** ship `src/`, `drizzle/`, and `node_modules`, then run
`start`. Do not look for a compiled server entrypoint — unlike `@synara/server`,
which builds to `dist/index.mjs`, this app deliberately has none.

## Tests

`bun run test` requires Postgres and a `TEST_DATABASE_URL`; without it the
database-backed suites skip. WorkOS is never called: `src/testing/fakeWorkos.ts`
serves a JWKS from a freshly generated key pair, mints access tokens signed by
it, and answers the OTP, PKCE, and refresh grants, so the auth path is
exercised end to end with no network. The same module backs the dev stub above.

Create the separate `synara_accounts_test` database before running:

```sh
docker compose -f docker-compose.yml up -d
TEST_DATABASE_URL=postgres://synara:synara@localhost:5432/synara_accounts_test bun run test
```

Use a disposable test database, separate from personal development and production
state. Fixture setup can remove or replace registry rows; API and E2E suites
sharing that test database must run sequentially.

The billing suites and the billing-lifecycle case create, migrate, and drop their
own UUID-named temporary databases so parallel files cannot erase one another's
fixtures. Their **test-only** PostgreSQL role needs `CREATEDB`; the local Docker
Postgres owner already has it. Use a dedicated disposable server/role for
`TEST_DATABASE_URL`, never a production connection, and do not grant `CREATEDB`
to the production runtime role. Vendor sandbox E2E uses another separate database.

## Account erasure

`DELETE /api/v1/me` requires the existing authenticated device session and a JSON
body with `confirmation: "delete"` and the current verified account email. The
target is always the authenticated owner, never a caller-supplied user ID. A
successful request returns `202 {"status":"pending"}`; clients then sign out.
The owner-only desktop RPC also fences the account shown in the confirmation
against an intervening account switch. Local computer chat history is preserved.

Migration `0022_account_deletions.sql` adds the private durable deletion queue.
Requests immediately hide the public profile, unlink host identities, expire
activities and refuse subsequent authenticated access. Maintenance retries
identity-provider deletion, avatar removal and owner-scoped data cleanup after
failures or restarts. A second purge after 24 hours catches late writes; a
completed queue tombstone remains for 30 days. Tunnel allocation metadata is
anonymized and retained for cleanup rather than losing the identifiers needed
to remove the remote resources. No existing migration or other owner's data is
rewritten. Provider account deletion is not proof of upstream Apple OAuth token
revocation; that requires separate production qualification.

## Managed remote access

The current app uses [managed Cloudflare tunnels](../../docs/cloudflare-remote.md). No relay secret is required for WorkOS startup or normal remote access. Configure the four Cloudflare variables together and explicit remote test users. Tunnel allocation and code rendezvous migrations are additive; admin tokens remain in the account service. The retired relay-ticket endpoint returns 410 and the internal revocation endpoint returns 401. Ticket issuance and the relay polling feed have been removed; hosts use authenticated authorization snapshots and acknowledge durable device revocations.

The [remote MVP handoff](../../docs/implementation/cloudflare-remote/READINESS.md) lists the service configuration, client settings and live acceptance checks in dependency order.

### Remote access metrics

The API writes one JSON line with `event = remote_access` per nonempty minute
and flushes the last window on graceful shutdown. Filter the API container's
stdout for that event. Each row has a fixed stage, HTTP status, fixed outcome,
request count and `over2s` count. `windowMs` is the elapsed reporting interval.
No request or response body, raw URL, header, identifier or error text enters
the report. The counters stay in memory and require no database or provider calls.

Group by stage and outcome, summing `count` and `over2s` across windows. Compare
failures and slow requests with all completed requests **at that stage**.
Refresh and registration serve all account clients. Host polling and retries
can contribute many requests. A batch can return HTTP 200 with `partial_grant`
or `no_grants`, and authorization can return 200 with `owner_not_member`.
Treat missing windows as unknown. Startup failures, abrupt stops, platform
sampling and requests rejected before route handling can all leave gaps.

On `provision_tunnel`, a 429 with `rate_limited` is the API's own limit.
An upstream Cloudflare 429 appears as `502 cloudflare_rate_limited`.
Other Cloudflare provisioning failures appear as `502 cloudflare_error`.
During account and host authorization, `identity_rate_limited` distinguishes
membership throttling from other identity lookup failures.

For ongoing 5xx or latency increases, check the account service and its upstreams.
For isolated 401 or 403 responses, follow the
[pairing runbook](../../docs/cloudflare-remote.md#diagnosing-a-rejected-pairing-code).
Compare with [client outcomes](../../docs/diagnostics.md) for actual connections.
A grant can succeed even when a later tunnel upgrade fails.
