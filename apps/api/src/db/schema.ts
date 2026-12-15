import type { SocialLinks } from "@synara/shared/socialLinks";
import type {
  DevicePublicKeyJwk,
  HostPublicKeyJwk,
  SyncKeyWrap,
  SavedInboxRecap,
} from "@synara/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const accountActivity = pgTable(
  "account_activity",
  {
    accountKey: text("account_key").primaryKey(),
    lastOpenedHour: timestamp("last_opened_hour", { withTimezone: true }).notNull(),
  },
  (t) => [index("account_activity_opened_hour_idx").on(t.lastOpenedHour)],
).enableRLS();

export type HostEndpoint = { url: string; transport: "lan" | "tailscale" | "cloudflare" };

export const accountDeletions = pgTable("account_deletions", {
  userId: text("user_id").primaryKey(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  identityDeletedAt: timestamp("identity_deleted_at", { withTimezone: true }),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
}).enableRLS();

export const artifactPublications = pgTable(
  "artifact_publications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    artifactId: text("artifact_id").notNull(),
    revision: text("revision").notNull(),
    title: text("title").notNull(),
    html: text("html"),
    objectKey: text("object_key"),
    storageAttemptAt: timestamp("storage_attempt_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("artifact_publications_owner_idx").on(t.userId, t.artifactId),
    index("artifact_publications_pending_idx")
      .on(t.storageAttemptAt, t.id)
      .where(sql`${t.html} IS NOT NULL`),
    check(
      "artifact_publications_has_body",
      sql`${t.html} IS NOT NULL OR ${t.objectKey} IS NOT NULL`,
    ),
  ],
).enableRLS();

// One durable cleanup record per in-flight or retired immutable object.
export const artifactObjectCleanup = pgTable(
  "artifact_object_cleanup",
  {
    key: text("key").primaryKey(),
    uploading: boolean("uploading").notNull().default(false),
    deleteAfter: timestamp("delete_after", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("artifact_object_cleanup_due_idx").on(t.deleteAfter)],
).enableRLS();

export const inboxRecaps = pgTable(
  "inbox_recaps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    orgId: text("org_id").notNull(),
    sourceHostId: uuid("source_host_id").notNull(),
    sourceHostName: text("source_host_name").notNull(),
    day: text("day").notNull(),
    timezone: text("timezone").notNull(),
    recap: jsonb("recap").$type<SavedInboxRecap["recap"]>(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, precision: 3 }),
    savedAt: timestamp("saved_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("inbox_recaps_source_day_unique").on(
      table.userId,
      table.orgId,
      table.sourceHostId,
      table.day,
      table.timezone,
    ),
    index("inbox_recaps_history_idx").on(table.userId, table.orgId, table.savedAt, table.id),
  ],
).enableRLS();

// Only the account API accesses these tables, as their database owner. WorkOS
// authorization stays in API routes; default-deny RLS blocks non-owner roles
// (including Supabase anon/authenticated) even when table grants are present.
// Keep new tables RLS-enabled without client-facing policies.
export const hosts = pgTable(
  "hosts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerOrgId: text("owner_org_id").notNull(),
    ownerUserId: text("owner_user_id").notNull(),
    environmentId: text("environment_id").notNull(),
    name: text("name").notNull(),
    platform: text("platform", { enum: ["darwin", "linux", "windows"] }).notNull(),
    kind: text("kind", { enum: ["local", "ssh-managed"] }).notNull(),
    endpoints: jsonb("endpoints").$type<HostEndpoint[]>().notNull().default([]),
    appVersion: text("app_version"),
    discoverable: boolean("discoverable").notNull().default(true),
    publicKeyJwk: jsonb("public_key_jwk").$type<HostPublicKeyJwk>(),
    keyGeneration: integer("key_generation").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("hosts_owner_org_environment_unique").on(table.ownerOrgId, table.environmentId),
    index("hosts_owner_user_idx").on(table.ownerUserId),
    // completeLink sweeps same-environment rows by (environment_id,
    // owner_user_id); without this the sweep seq-scans hosts inside the
    // linking critical section.
    index("hosts_environment_idx").on(table.environmentId),
  ],
).enableRLS();

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    publicKeyJwk: jsonb("public_key_jwk").$type<DevicePublicKeyJwk>().notNull(),
    jkt: text("jkt").notNull(),
    displayName: text("display_name").notNull(),
    platform: text("platform", {
      enum: ["darwin", "ios", "linux", "windows", "web"],
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("devices_user_jkt_active_unique")
      .on(table.userId, table.jkt)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
).enableRLS();

/** Verified provider sessions bound to a device; never populated from client claims. */
export const deviceAccountSessions = pgTable(
  "device_account_sessions",
  {
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    sessionId: text("session_id").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("device_account_sessions_binding_unique").on(table.deviceId, table.sessionId),
    index("device_account_sessions_session_idx").on(table.userId, table.sessionId),
  ],
).enableRLS();

export const deviceRevocationDeliveries = pgTable(
  "device_revocation_deliveries",
  {
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    hostId: uuid("host_id").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("device_revocation_deliveries_unique").on(table.deviceId, table.hostId),
    index("device_revocation_deliveries_host_idx").on(table.hostId),
  ],
).enableRLS();

export const linkChallenges = pgTable(
  "link_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    nonce: text("nonce").notNull(),
    ownerUserId: text("owner_user_id"),
    ownerOrgId: text("owner_org_id"),
    // Deliberately no FK. Complete consumes challenge -> host, while host
    // deletion otherwise locks host -> challenge for ON DELETE SET NULL and
    // the inverse order can deadlock. A missing host is resolved explicitly.
    hostId: uuid("host_id"),
    environmentId: text("environment_id"),
    deviceCodeHash: text("device_code_hash"),
    userCode: text("user_code"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("link_challenges_device_code_hash_unique").on(table.deviceCodeHash),
    uniqueIndex("link_challenges_user_code_unique").on(table.userCode),
    index("link_challenges_expires_at_idx").on(table.expiresAt),
  ],
).enableRLS();

export const revocationEvents = pgTable(
  "revocation_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    // Deliberately no foreign key: unlink/delete events must outlive the host.
    hostId: uuid("host_id").notNull(),
    kind: text("kind", {
      enum: ["discoverability_off", "org_departure", "device_revoked", "host_unlinked"],
    }).notNull(),
    subject: text("subject"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("revocation_events_created_at_idx").on(table.createdAt)],
).enableRLS();

/**
 * One host's end-to-end encrypted configuration — SSH destination, launcher
 * config, host-key verification policy (ADR 0004). The service stores opaque
 * bytes and is deliberately incapable of reading them: it enforces ownership
 * and versioning and nothing else.
 *
 * `host_id` is the primary key with NO foreign key, mirroring
 * `revocation_events`: host deletion must never destroy the secrets by
 * cascade order. Deletion is explicit and owner-driven (the host DELETE route
 * removes the row in the same transaction), so a host row disappearing for
 * any other reason — a future cleanup job, a manual fix — leaves the
 * ciphertext recoverable rather than silently gone.
 *
 * `owner_user_id` is stored rather than joined for the same reason: the
 * authorization check must not depend on a `hosts` row that may not exist,
 * and the owner id is bound into the ciphertext's AAD client-side, so the
 * column is also what a client needs to open the blob it gets back.
 */
export const hostSecrets = pgTable(
  "host_secrets",
  {
    hostId: uuid("host_id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull(),
    // base64url as produced by sealHostSecret. Stored as text, not bytea:
    // the client codec is base64url on both sides, and decoding to bytes here
    // would introduce a second, divergent codec at exactly the layer that
    // must not interpret the value. The bytes round-trip verbatim.
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    // Monotonic per host and the compare-and-swap key. Also bound into the
    // ciphertext's AAD, so the column and the blob cannot drift apart
    // undetected.
    version: integer("version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("host_secrets_owner_user_idx").on(table.ownerUserId)],
).enableRLS();

/**
 * Bounded history of superseded Host Secret versions — recovery from a bad
 * write (spec §3), not an audit log. Trimmed to the last
 * HOST_SECRET_HISTORY_LIMIT per host on every write, so one host's history
 * can never grow without bound however often its config is edited.
 *
 * No foreign key to `host_secrets` for the same reason that table has none to
 * `hosts`: the history's whole purpose is to outlive a write that destroyed
 * the current row's usefulness.
 */
export const hostSecretVersions = pgTable(
  "host_secret_versions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    hostId: uuid("host_id").notNull(),
    ownerUserId: text("owner_user_id").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    version: integer("version").notNull(),
    // When this row was the CURRENT secret, carried over from host_secrets so
    // a restore reports when the config it recovers was actually written.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("host_secret_versions_host_version_unique").on(table.hostId, table.version),
  ],
).enableRLS();

/**
 * A wrapped Sync Key in flight between two of ONE user's devices during
 * pairing (ADR 0004). The service relays it and cannot open it — the wrap is
 * under a key derived from an ECDH shared secret whose private halves never
 * leave the devices.
 *
 * Keyed by recipient device: a device has at most one wrap waiting, and a
 * second upload replaces it rather than queueing, so a stalled pairing cannot
 * accumulate rows and a retry always delivers the newest attempt.
 *
 * Single delivery: the recipient's fetch DELETEs the row in the same
 * statement. `owner_user_id` is stored so the delivery check never needs the
 * `devices` row, and no foreign key exists for the reason the other tables
 * here have none — deletion order must not destroy data mid-pairing.
 */
export const syncKeyWraps = pgTable(
  "sync_key_wraps",
  {
    recipientDeviceId: uuid("recipient_device_id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull(),
    wrap: jsonb("wrap").$type<SyncKeyWrap>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Undelivered wraps are swept at this bound. A pairing that never
    // completes must not leave a wrap addressable forever: the blob is
    // useless without the recipient's private key, but an unbounded table of
    // them is still a liability nobody is watching.
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("sync_key_wraps_owner_user_idx").on(table.ownerUserId),
    index("sync_key_wraps_expires_at_idx").on(table.expiresAt),
  ],
).enableRLS();

/**
 * The part of a user's identity Synara owns. Keyed by WorkOS user id because
 * WorkOS is the authority on who someone is — this table only holds what
 * WorkOS has no opinion about. A row existing is what "onboarding completed"
 * means; there is deliberately no separate flag to drift from it.
 *
 * There is no foreign key to a users table for the same reason `hosts` has
 * none: identity lives in WorkOS, so orphaned rows are tolerated until webhook
 * cleanup exists (future work).
 */
export const profiles = pgTable("profiles", {
  userId: text("user_id").primaryKey(),
  handle: text("handle").notNull().unique(),
  displayName: text("display_name").notNull(),
  avatarColor: text("avatar_color").notNull(),
  themeAccentLight: text("theme_accent_light"),
  themeAccentDark: text("theme_accent_dark"),
  accentColor: text("accent_color"),
  socialLinks: jsonb("social_links").$type<SocialLinks>(),
  public: boolean("public").notNull().default(false),
  utcOffsetMinutes: integer("utc_offset_minutes").notNull().default(0),
  avatarSource: text("avatar_source", { enum: ["sso", "uploaded", "placeholder"] })
    .notNull()
    .default("sso"),
  avatarKey: text("avatar_key"),
  avatarSsoUrl: text("avatar_sso_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/**
 * Per-minute model-attributed usage counters — the account-side mirror of the
 * local profile stats, at the same depth (provider, model, reasoning) and
 * with NO content: a row is a key plus counters, never a trace.
 *
 * Rows hold ABSOLUTE values and are upserted, not incremented: one
 * environment is the only writer of its own minute-buckets and re-pushes a
 * bucket as it grows, so `ON CONFLICT DO UPDATE` makes retries and
 * mid-minute re-pushes idempotent where increments would double-count.
 *
 * `reasoning` is part of the key, so "no reasoning" is stored as the empty
 * string rather than NULL — Postgres unique indexes treat NULLs as
 * distinct, which would let duplicate no-reasoning buckets accumulate. The
 * route maps the wire's null to '' on write and back on read.
 */
export const usageModelStats = pgTable(
  "usage_model_stats",
  {
    userId: text("user_id").notNull(),
    orgId: text("org_id").notNull(),
    environmentId: text("environment_id").notNull(),
    minute: timestamp("minute", { withTimezone: true }).notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    reasoning: text("reasoning").notNull().default(""),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
    turns: bigint("turns", { mode: "number" }).notNull().default(0),
    prompts: bigint("prompts", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("usage_model_stats_bucket_unique").on(
      table.userId,
      table.environmentId,
      table.minute,
      table.provider,
      table.model,
      table.reasoning,
    ),
  ],
).enableRLS();

/**
 * Per-minute skill/agent run counters. Synced for the owner's own
 * account-side dashboard and NEVER served publicly: which skills someone
 * runs reveals what they work on, where the model mix only reveals how much.
 */
export const usageSkillStats = pgTable(
  "usage_skill_stats",
  {
    userId: text("user_id").notNull(),
    orgId: text("org_id").notNull(),
    environmentId: text("environment_id").notNull(),
    minute: timestamp("minute", { withTimezone: true }).notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["skill", "agent"] }).notNull(),
    runs: bigint("runs", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("usage_skill_stats_bucket_unique").on(
      table.userId,
      table.environmentId,
      table.minute,
      table.name,
      table.kind,
    ),
    index("usage_skill_stats_user_minute").on(table.userId, table.minute),
  ],
).enableRLS();

/** Retired allocations outlive host deletion so external cleanup is recoverable. */
export const remoteTunnels = pgTable(
  "remote_tunnels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hostId: uuid("host_id").notNull(),
    ownerUserId: text("owner_user_id").notNull(),
    ownerOrgId: text("owner_org_id").notNull(),
    environmentId: text("environment_id").notNull(),
    keyGeneration: integer("key_generation").notNull(),
    hostname: text("hostname").notNull(),
    tunnelName: text("tunnel_name").notNull(),
    tunnelId: text("tunnel_id"),
    dnsRecordId: text("dns_record_id"),
    originPort: integer("origin_port").notNull(),
    desired: boolean("desired").notNull().default(true),
    ready: boolean("ready").notNull().default(false),
    leaseId: uuid("lease_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("remote_tunnels_active_host_unique")
      .on(table.hostId)
      .where(sql`${table.desired} = true`),
    uniqueIndex("remote_tunnels_hostname_unique").on(table.hostname),
    uniqueIndex("remote_tunnels_name_unique").on(table.tunnelName),
    index("remote_tunnels_cleanup_idx").on(table.desired, table.cleanedAt),
  ],
).enableRLS();

export const remotePairingCodes = pgTable(
  "remote_pairing_codes",
  {
    inviteId: uuid("invite_id").primaryKey(),
    hostId: uuid("host_id").notNull(),
    ownerUserId: text("owner_user_id").notNull(),
    ownerOrgId: text("owner_org_id").notNull(),
    keyGeneration: integer("key_generation").notNull(),
    code: text("code").notNull(),
    bundle: jsonb("bundle").$type<import("@synara/contracts").RemotePairingBundle | null>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    claimedJkt: text("claimed_jkt"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("remote_pairing_codes_code_unique").on(table.code),
    index("remote_pairing_codes_expiry_idx").on(table.expiresAt),
  ],
).enableRLS();

export const remotePairingBudgets = pgTable("remote_pairing_budgets", {
  key: text("key").primaryKey(),
  attempts: integer("attempts").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}).enableRLS();

// Tokens are accessible only to the account API owner role; never public clients.
export const liveActivities = pgTable(
  "live_activities",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id").notNull(),
    orgId: text("org_id").notNull(),
    sessionId: text("session_id").notNull(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    deliveryKind: text("delivery_kind")
      .$type<"liveactivity" | "notification">()
      .notNull()
      .default("liveactivity"),
    notificationSource: text("notification_source"),
    request: jsonb("request").$type<import("@synara/contracts").RegisterLiveActivity>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ended: boolean("ended").notNull().default(false),
    dirty: boolean("dirty").notNull().default(true),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastTimestamp: bigint("last_timestamp", { mode: "number" }).notNull().default(0),
    lastPayload: text("last_payload"),
  },
  (table) => [
    index("live_activities_delivery_idx").on(table.ended, table.nextAttemptAt),
    uniqueIndex("live_activities_notification_source_idx").on(
      table.deviceId,
      table.notificationSource,
    ),
  ],
).enableRLS();

export const liveActivityHosts = pgTable("live_activity_hosts", {
  hostId: uuid("host_id")
    .primaryKey()
    .references(() => hosts.id, { onDelete: "cascade" }),
  keyGeneration: integer("key_generation").notNull(),
  snapshot: jsonb("snapshot")
    .$type<import("@synara/contracts").LiveActivityHostSnapshot>()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

// A database cannot share provider identifiers between test and real billing.
export const billingEnvironment = pgTable(
  "billing_environment",
  {
    id: integer("id").primaryKey().default(1),
    environment: text("environment", { enum: ["sandbox", "production"] }).notNull(),
  },
  (table) => [
    check("billing_environment_singleton", sql`${table.id} = 1`),
    check("billing_environment_mode", sql`${table.environment} IN ('sandbox', 'production')`),
  ],
).enableRLS();

// Commercial state never owns host/device trust or conversation data.
export const billingAccounts = pgTable("billing_accounts", {
  userId: text("user_id").primaryKey(),
  customerId: text("customer_id").unique(),
  productIds: jsonb("product_ids").$type<readonly string[]>().notNull().default([]),
  accessGranted: boolean("access_granted").notNull().default(false),
  subscriptionStatus: text("subscription_status"),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  hasSubscription: boolean("has_subscription").notNull().default(false),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  checkoutId: uuid("checkout_id"),
  checkoutAttemptId: uuid("checkout_attempt_id"),
  checkoutProductId: text("checkout_product_id"),
  checkoutUrl: text("checkout_url"),
  checkoutInterval: text("checkout_interval", { enum: ["month", "year"] }),
  checkoutExpiresAt: timestamp("checkout_expires_at", { withTimezone: true }),
  // Permanent minimum tombstone: a later webhook cannot recreate a deleted account.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}).enableRLS();

// Keep only routing identifiers after signature verification, never full payment payloads.
export const billingWebhookEvents = pgTable(
  "billing_webhook_events",
  {
    eventId: text("event_id").primaryKey(),
    userId: text("user_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
  },
  (table) => [
    index("billing_webhook_events_pending_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.handledAt} IS NULL`),
  ],
).enableRLS();
