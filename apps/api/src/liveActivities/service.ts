import type pg from "pg";
import { Schema } from "effect";
import {
  LiveActivityHostSnapshot,
  type CompletionPreviewRecipient,
  type CompletionPreviewWatch,
  type RegisterLiveActivity,
  type RegisterTurnNotification,
  type RemoveTurnNotifications,
  type LiveActivitySource,
} from "@synara/contracts";
import { HostAuthDomainError, type HostRecord } from "../identity/interfaces";
import type { ActivityDelivery, NotificationDelivery, ApnsResult } from "./apns";
import { liveActivityContent } from "./presentation";

type Owner = { userId: string; orgId: string; sessionId: string };
type ActivityRow = {
  id: string;
  delivery_kind: "liveactivity" | "notification";
  notification_source: string | null;
  user_id: string;
  org_id: string;
  session_id: string;
  device_id: string;
  request: RegisterLiveActivity & {
    hostGenerations?: Record<string, number>;
    sourcesRegisteredAt?: Record<string, number>;
    deliveredSource?: Pick<LiveActivitySource, "hostId" | "threadId" | "turnId">;
    preview?: CompletionPreviewRecipient;
  };
  created_at: Date;
  expires_at: Date;
  ended: boolean;
  last_timestamp: string;
  last_payload: string | null;
  attempts: number;
};
type DeliveryRow = Omit<ActivityRow, "id" | "notification_source" | "ended" | "request"> & {
  request: Omit<ActivityRow["request"], "preview"> & {
    preview?: Pick<CompletionPreviewRecipient, "key">;
  };
};
const fail = (message: string) => {
  throw new HostAuthDomainError(403, "unauthorized", message);
};
const key = (source: { threadId: string; turnId: string }) =>
  JSON.stringify([source.threadId, source.turnId]);
const sourceIdentity = ({ hostId, threadId, turnId }: LiveActivitySource) =>
  JSON.stringify([hostId, threadId, turnId]);
const swiftEpoch = 978307200;
/**
 * How old a membership or billing read made before the row transaction may be
 * when it is used to decide the send, counted from that read's own answer. The
 * reads normally precede it by milliseconds; one that aged past this (a slow
 * sibling read, a transaction that waited for a pooled connection) is made
 * again inside, so removal still stops a push as promptly as it did.
 */
const PROVIDER_READ_MAX_AGE_MS = 2_000;

/** Durable, coalescing outbox: each activity owns the newest desired snapshot.
 * APNs is at-least-once. A row lock serializes sends, revision fences registration,
 * and a monotonic APNs timestamp keeps delayed/retried updates from winning.
 */
export function createLiveActivityService(options: {
  pool: pg.Pool;
  environment: "sandbox" | "production" | "both";
  send: (delivery: ActivityDelivery) => Promise<ApnsResult>;
  sendNotification?: (delivery: NotificationDelivery) => Promise<ApnsResult>;
  isMember: (userId: string, orgId: string) => Promise<boolean>;
  isRemoteAccessAllowed?: (userId: string) => Promise<boolean>;
}) {
  const { pool } = options;
  async function transaction<T>(run: (db: pg.PoolClient) => Promise<T>) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const result = await run(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  async function registerDestination(
    owner: Owner,
    request: RegisterLiveActivity,
    kind: ActivityRow["delivery_kind"],
    preview?: CompletionPreviewRecipient,
  ) {
    const notificationSource =
      kind === "notification"
        ? JSON.stringify([
            owner.orgId,
            request.sources[0]!.hostId,
            request.sources[0]!.threadId,
            request.sources[0]!.turnId,
          ])
        : null;
    if (options.environment !== "both" && request.environment !== options.environment)
      fail("Push environment is not configured");
    await transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `live-activity:${owner.userId}`,
      ]);
      const device = await db.query<{ id: string }>(
        `SELECT d.id FROM devices d
        JOIN device_account_sessions s ON s.device_id = d.id
        WHERE d.user_id=$1 AND d.jkt=$2 AND d.revoked_at IS NULL
        AND s.user_id=$1 AND s.session_id=$3 AND s.revoked_at IS NULL`,
        [owner.userId, request.deviceJkt, owner.sessionId],
      );
      if (!device.rows[0]) fail("Register this device before enabling push updates");
      const hostIds = [...new Set(request.sources.map((source) => source.hostId))];
      const hosts = await db.query<{ id: string; key_generation: number }>(
        `SELECT id,key_generation FROM hosts WHERE id=ANY($1::uuid[])
        AND owner_user_id=$2 AND owner_org_id=$3 AND public_key_jwk IS NOT NULL`,
        [hostIds, owner.userId, owner.orgId],
      );
      if (hosts.rowCount !== hostIds.length) fail("Activity computers must belong to this account");
      const boundRequest = {
        // Copy only the public registration; delivery tombstones are server-owned.
        activityId: request.activityId,
        deviceJkt: request.deviceJkt,
        revision: request.revision,
        token: request.token,
        environment: request.environment,
        ...(preview ? { preview: { key: preview.key, proof: preview.proof } } : {}),
        sources: request.sources.map(({ hostId, threadId, turnId, displayId }) => ({
          hostId,
          threadId,
          turnId,
          displayId,
        })),
        hostGenerations: Object.fromEntries(
          hosts.rows.map((host) => [host.id, host.key_generation]),
        ),
        // Server-owned metadata: a new exact-turn watch needs its own first-report window.
        sourcesRegisteredAt: Object.fromEntries(
          request.sources.map((source) => [sourceIdentity(source), Date.now()]),
        ),
      };
      // An ordinary device token legitimately owns several exact-turn watches.
      if (kind === "liveactivity") {
        const collision = await db.query(
          "SELECT id FROM live_activities WHERE delivery_kind='liveactivity' AND NOT ended AND request->>'token'=$1 AND id<>$2",
          [request.token, request.activityId],
        );
        if (collision.rowCount) fail("Push token is already registered");
      }
      const previous = (
        await db.query<ActivityRow>(
          "SELECT * FROM live_activities WHERE id=$1 OR (device_id=$2 AND notification_source=$3) FOR UPDATE",
          [request.activityId, device.rows[0]!.id, notificationSource],
        )
      ).rows[0];
      if (previous) {
        if (
          previous.delivery_kind !== kind ||
          previous.notification_source !== notificationSource ||
          previous.user_id !== owner.userId ||
          previous.org_id !== owner.orgId ||
          previous.session_id !== owner.sessionId ||
          previous.device_id !== device.rows[0]!.id
        )
          fail("Activity belongs to another session");
        if (
          hosts.rows.some(
            (host) =>
              previous.request.hostGenerations?.[host.id] !== undefined &&
              previous.request.hostGenerations[host.id] !== host.key_generation,
          )
        )
          fail("Host identity changed");
        // A different UUID/reconnect cannot resend an already delivered exact turn.
        if (previous.ended || previous.expires_at.getTime() <= Date.now()) {
          if (kind === "notification") return;
          fail("Activity has ended");
        }
        if (request.revision <= previous.request.revision) return;
        const previousSources = new Set(previous.request.sources.map(sourceIdentity));
        for (const source of request.sources) {
          const identity = sourceIdentity(source);
          // Rotation, aliases or another source changing must not renew this watch.
          if (previousSources.has(identity)) {
            boundRequest.sourcesRegisteredAt[identity] =
              previous.request.sourcesRegisteredAt?.[identity] ?? previous.created_at.getTime();
          }
        }
        // A key proof is signed over the canonical watch ID; a duplicate UUID
        // can refresh the generic watch but cannot authorize its preview.
        const { preview, ...genericRequest } = boundRequest;
        const nextRequest = {
          ...genericRequest,
          ...(previous.id === request.activityId && preview ? { preview } : {}),
          activityId: previous.id,
        };
        await db.query(
          `UPDATE live_activities SET request=$2, dirty=true, attempts=0, next_attempt_at=now() WHERE id=$1`,
          [previous.id, JSON.stringify(nextRequest)],
        );
      } else {
        const count = (
          await db.query<{ count: string }>(
            "SELECT count(*) FROM live_activities WHERE user_id=$1 AND delivery_kind=$2 AND NOT ended AND expires_at>now()",
            [owner.userId, kind],
          )
        ).rows[0];
        if (Number(count?.count) >= (kind === "notification" ? 64 : 8))
          fail("Too many active push subscriptions");
        await db.query(
          `INSERT INTO live_activities (id,user_id,org_id,session_id,device_id,request,delivery_kind,notification_source,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()+($9*interval '1 hour'))`,
          [
            request.activityId,
            owner.userId,
            owner.orgId,
            owner.sessionId,
            device.rows[0]!.id,
            JSON.stringify(boundRequest),
            kind,
            notificationSource,
            kind === "notification" ? 24 : 4,
          ],
        );
      }
    });
  }

  function register(owner: Owner, request: RegisterLiveActivity) {
    return registerDestination(owner, request, "liveactivity");
  }

  function registerNotification(owner: Owner, request: RegisterTurnNotification) {
    if (!options.sendNotification) fail("Completion push is not configured");
    return registerDestination(
      owner,
      {
        activityId: request.notificationId,
        deviceJkt: request.deviceJkt,
        revision: request.revision,
        token: request.token,
        environment: request.environment,
        sources: [request.source],
      },
      "notification",
      request.preview,
    );
  }

  async function remove(
    owner: Owner,
    id: string,
    kind: ActivityRow["delivery_kind"] = "liveactivity",
  ) {
    // Keep a tombstone until expiry; a late registration cannot resurrect a dismissed activity.
    await pool.query(
      `UPDATE live_activities SET ended=true, request=jsonb_set(request-'preview','{token}','""')
      WHERE id=$1 AND user_id=$2 AND org_id=$3 AND session_id=$4 AND delivery_kind=$5`,
      [id, owner.userId, owner.orgId, owner.sessionId, kind],
    );
  }

  // Logout/forget need one bounded revocation request, independent of how many
  // exact turns the phone watched before suspension.
  async function removeNotifications(owner: Owner, request: RemoveTurnNotifications) {
    await pool.query(
      `UPDATE live_activities a SET ended=true,request=jsonb_set(request-'preview','{token}','""')
      WHERE a.delivery_kind='notification' AND a.user_id=$1 AND a.org_id=$2 AND a.session_id=$3
      AND a.device_id IN (SELECT d.id FROM devices d JOIN device_account_sessions s ON s.device_id=d.id
        WHERE d.user_id=$1 AND d.jkt=$4 AND s.user_id=$1 AND s.session_id=$3)
      AND ($5::text IS NULL OR a.request->'sources' @> $6::jsonb)`,
      [
        owner.userId,
        owner.orgId,
        owner.sessionId,
        request.deviceJkt,
        request.hostId ?? null,
        JSON.stringify(request.hostId ? [{ hostId: request.hostId }] : []),
      ],
    );
  }

  async function watches(host: HostRecord) {
    // One checkout and one snapshot. Keep the two limits independent: a
    // notification may contribute both an ordinary turn and a preview.
    type Turn = Pick<LiveActivitySource, "threadId" | "turnId">;
    type PreviewRow = {
      id: string;
      jkt: string;
      source: LiveActivitySource;
      preview: CompletionPreviewRecipient;
    };
    type WatchRow = (Turn & { recipients: null }) | { recipients: PreviewRow[] };
    const { rows } = await pool.query<WatchRow>({
      name: "synara-live-watches-v1",
      text: `WITH active AS (
        SELECT id, created_at, device_id, session_id, delivery_kind, request
        FROM live_activities
        WHERE NOT ended AND expires_at>now() AND user_id=$1 AND org_id=$2
      ), turns AS (
        SELECT DISTINCT source FROM active a,
          LATERAL jsonb_array_elements(a.request->'sources') source
        WHERE source->>'hostId'=$3
        LIMIT 257
      ), previews AS (
        SELECT a.id, a.created_at, d.jkt, a.request->'sources'->0 AS source, a.request->'preview' AS preview
        FROM active a
        JOIN devices d ON d.id=a.device_id AND d.user_id=$1 AND d.revoked_at IS NULL
        JOIN device_account_sessions s ON s.device_id=a.device_id AND s.user_id=$1
          AND s.session_id=a.session_id AND s.revoked_at IS NULL
        WHERE a.delivery_kind='notification' AND a.request ? 'preview'
          AND a.request->'sources'->0->>'hostId'=$3
          AND a.request->'hostGenerations'->>$3=$4
        ORDER BY a.created_at,a.id LIMIT 64
      )
      SELECT source->>'threadId' AS "threadId",source->>'turnId' AS "turnId",
        NULL::json AS recipients FROM turns
      UNION ALL
      SELECT NULL,NULL,json_agg(p ORDER BY p.created_at,p.id) FROM previews p HAVING count(*)>0`,
      values: [host.ownerUserId, host.ownerOrgId, host.id, String(host.keyGeneration)],
    });
    const turns: Turn[] = [];
    const previews: CompletionPreviewWatch[] = [];
    for (const row of rows) {
      if (row.recipients === null) {
        if (turns.length === 256) fail("Too many watched turns");
        turns.push({ threadId: row.threadId, turnId: row.turnId });
      } else {
        for (const { id, jkt, source, preview } of row.recipients) {
          previews.push({
            notificationId: id,
            threadId: source.threadId,
            turnId: source.turnId,
            deviceJkt: jkt,
            displayId: source.displayId,
            preview,
          });
        }
      }
    }
    return { turns, previews };
  }

  async function publish(host: HostRecord, snapshot: LiveActivityHostSnapshot) {
    // Keep unknown fields, including any accidental cleartext, out of durable snapshots.
    const validatedSnapshot = Schema.decodeUnknownSync(LiveActivityHostSnapshot)(snapshot);
    await transaction(async (db) => {
      // Recheck the verified generation under this transaction's host lock; the
      // proof verifier uses a separate transaction, so never hold its lock here.
      const current = await db.query(
        `SELECT id FROM hosts WHERE id=$1 AND key_generation=$2
      AND owner_user_id=$3 AND owner_org_id=$4 AND public_key_jwk IS NOT NULL FOR UPDATE`,
        [host.id, host.keyGeneration, host.ownerUserId, host.ownerOrgId],
      );
      if (!current.rowCount) fail("Host identity changed");
      await db.query(
        `INSERT INTO live_activity_hosts(host_id,key_generation,snapshot)
      VALUES($1,$2,$3) ON CONFLICT(host_id) DO UPDATE SET key_generation=$2,snapshot=$3,updated_at=now()
      WHERE live_activity_hosts.key_generation<>$2 OR (live_activity_hosts.snapshot->>'sequence')::bigint <= $4`,
        [
          host.id,
          host.keyGeneration,
          JSON.stringify(validatedSnapshot),
          validatedSnapshot.sequence,
        ],
      );
      await db.query(
        `UPDATE live_activities SET dirty=true,next_attempt_at=CASE WHEN attempts=0 THEN now() ELSE next_attempt_at END WHERE NOT ended AND user_id=$1 AND org_id=$2
      AND request->'sources' @> $3::jsonb`,
        [host.ownerUserId, host.ownerOrgId, JSON.stringify([{ hostId: host.id }])],
      );
    });
  }

  async function deliver(due: { id: string; user_id: string; org_id: string }) {
    const { id } = due;
    // Provider reads (live membership, billing) run before the row transaction,
    // so a slow WorkOS or Polar answer never holds a pooled connection and the
    // row lock. Their results are applied below at the same points and with
    // the same precedence as before; the send and its bookkeeping stay inside
    // the row-locked transaction, serialized per activity.
    const [membership, remoteAccess] = await Promise.all([
      Promise.resolve()
        .then(() => options.isMember(due.user_id, due.org_id))
        .then(
          (value) => ({ ok: true as const, value, at: performance.now() }),
          (error: unknown) => ({ ok: false as const, error, at: performance.now() }),
        ),
      // Commercial outages must not send with a stale entitlement.
      options.isRemoteAccessAllowed
        ? Promise.resolve()
            .then(() => options.isRemoteAccessAllowed!(due.user_id))
            .catch(() => false)
            .then((allowed) => ({ allowed, at: performance.now() }))
        : undefined,
    ]);
    await transaction(async (db) => {
      // The host watch needs the recipient proof. Delivery only needs its
      // key, and only Live Activities use the per-source grace timestamps.
      const activity = (
        await db.query<DeliveryRow>(
          `SELECT delivery_kind, user_id, org_id, session_id, device_id,
            CASE WHEN delivery_kind='notification'
              THEN (request #- '{preview,proof}') - 'sourcesRegisteredAt'
              ELSE request END AS request,
            created_at, expires_at, last_timestamp, last_payload, attempts
          FROM live_activities
          WHERE id=$1 AND NOT ended AND next_attempt_at<=now() FOR UPDATE SKIP LOCKED`,
          [id],
        )
      ).rows[0];
      if (!activity) return;
      // Reads made for another owner do not apply, and a read is not fresh
      // enough to send on once it has aged: each one from its own answer, up
      // to the moment it is used, so neither a slow sibling read nor a wait
      // for a connection is overlooked. Ask again in both cases, as before.
      const sameOwner = activity.user_id === due.user_id && activity.org_id === due.org_id;
      const usable = (read: { readonly at: number }) =>
        sameOwner && performance.now() - read.at <= PROVIDER_READ_MAX_AGE_MS;
      const isMember = async () => {
        if (!usable(membership)) return options.isMember(activity.user_id, activity.org_id);
        // A membership lookup failure still fails this attempt, after the device check.
        if (!membership.ok) throw membership.error;
        return membership.value;
      };
      const stop = () =>
        db.query(
          `UPDATE live_activities SET ended=true,request=jsonb_set(request-'preview','{token}','""') WHERE id=$1`,
          [id],
        );
      const authorized = await db.query(
        `SELECT d.id FROM devices d JOIN device_account_sessions s ON s.device_id=d.id
        WHERE d.id=$1 AND d.user_id=$2 AND d.revoked_at IS NULL AND s.session_id=$3 AND s.user_id=$2 AND s.revoked_at IS NULL`,
        [activity.device_id, activity.user_id, activity.session_id],
      );
      if (!authorized.rowCount || !(await isMember())) {
        await stop();
        return;
      }
      const hostIds = [...new Set(activity.request.sources.map((source) => source.hostId))];
      const rows = await db.query<{
        id: string;
        key_generation: number;
        snapshot: LiveActivityHostSnapshot | null;
        updated_at: Date | null;
      }>(
        `SELECT h.id,h.key_generation,
          CASE WHEN $4::boolean THEN s.snapshot ELSE s.snapshot - 'previews' END AS snapshot,
          s.updated_at
        FROM hosts h LEFT JOIN live_activity_hosts s ON s.host_id=h.id AND s.key_generation=h.key_generation
        WHERE h.id=ANY($1::uuid[]) AND h.owner_user_id=$2 AND h.owner_org_id=$3 AND h.public_key_jwk IS NOT NULL`,
        [
          hostIds,
          activity.user_id,
          activity.org_id,
          activity.delivery_kind === "notification" && !!activity.request.preview,
        ],
      );
      if (
        rows.rowCount !== hostIds.length ||
        rows.rows.some(
          (host) => activity.request.hostGenerations?.[host.id] !== host.key_generation,
        )
      ) {
        await stop();
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const expired = activity.expires_at.getTime() <= Date.now();
      // Billing pauses delivery without revoking a device or extending its watch.
      // Ownership and key-generation checks above still retire revoked access.
      if (options.isRemoteAccessAllowed) {
        let allowed = false;
        try {
          allowed =
            remoteAccess && usable(remoteAccess)
              ? remoteAccess.allowed
              : await options.isRemoteAccessAllowed(activity.user_id);
        } catch {
          // Commercial outages must not send with a stale entitlement.
        }
        if (!allowed) {
          if (expired) await stop();
          else
            await db.query(
              "UPDATE live_activities SET next_attempt_at=now()+interval '30 seconds' WHERE id=$1",
              [id],
            );
          return;
        }
      }
      if (activity.delivery_kind === "notification") {
        // Missing/offline reports are never invented completions. Keep the
        // one-shot watch durable while the phone is suspended, up to its TTL.
        const source = activity.request.sources[0]!;
        const host = rows.rows.find((row) => row.id === source.hostId)!;
        const fresh = host.updated_at && Date.now() - host.updated_at.getTime() < 90000;
        const turn = fresh
          ? host.snapshot?.turns.find((turn) => key(turn) === key(source))
          : undefined;
        if (expired || turn?.state === "stopped") {
          await stop();
          return;
        }
        if (!turn || (turn.state !== "ready" && turn.state !== "failed")) {
          await db.query(
            "UPDATE live_activities SET dirty=false,next_attempt_at=now()+interval '30 seconds' WHERE id=$1",
            [id],
          );
          return;
        }
        const deliveredSource = {
          hostId: source.hostId,
          threadId: source.threadId,
          turnId: turn.effectiveTurnId ?? source.turnId,
        };
        // The original suspended-phone watch and a newer foreground registration
        // can both own this completion. Serialize their one-shot delivery together.
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          JSON.stringify([
            "turn-notification",
            activity.user_id,
            activity.org_id,
            activity.session_id,
            activity.device_id,
            activity.request.environment,
            deliveredSource,
          ]),
        ]);
        const delivered = await db.query(
          `SELECT id FROM live_activities
          WHERE delivery_kind='notification' AND device_id=$1 AND user_id=$2 AND org_id=$3
            AND session_id=$4 AND request->'deliveredSource'=$5::jsonb
            AND request->>'environment'=$6 LIMIT 1`,
          [
            activity.device_id,
            activity.user_id,
            activity.org_id,
            activity.session_id,
            JSON.stringify(deliveredSource),
            activity.request.environment,
          ],
        );
        if (delivered.rowCount) {
          await stop();
          return;
        }
        const recipientKey = activity.request.preview?.key;
        const preview =
          turn.state === "ready" && recipientKey
            ? host.snapshot?.previews?.find(
                (item) =>
                  item.notificationId === id &&
                  item.deviceJkt === activity.request.deviceJkt &&
                  item.recipientKey === recipientKey &&
                  item.threadId === source.threadId &&
                  item.turnId === source.turnId &&
                  item.effectiveTurnId === deliveredSource.turnId &&
                  item.displayId === source.displayId,
              )?.preview
            : undefined;
        const result = await options.sendNotification?.({
          environment: activity.request.environment,
          token: activity.request.token,
          notificationId: id,
          threadId: source.displayId,
          turnId: deliveredSource.turnId,
          result: turn.state === "ready" ? "completed" : "failed",
          ...(preview
            ? {
                preview: {
                  ...preview,
                  notificationId: id,
                  deviceJkt: activity.request.deviceJkt,
                  hostId: source.hostId,
                  sourceThreadId: source.threadId,
                  sourceTurnId: source.turnId,
                },
              }
            : {}),
        });
        if (result === "delivered") {
          await db.query(
            "UPDATE live_activities SET request=jsonb_set(request,'{deliveredSource}',$2::jsonb) WHERE id=$1",
            [id, JSON.stringify(deliveredSource)],
          );
        }
        if (
          result === "delivered" ||
          result === "invalid-token" ||
          result === "rejected" ||
          activity.attempts >= 7
        ) {
          await stop();
        } else {
          const attempts = activity.attempts + 1;
          await db.query(
            "UPDATE live_activities SET attempts=$2,next_attempt_at=now()+($3*interval '1 second') WHERE id=$1",
            [id, attempts, Math.min(300, 2 ** attempts)],
          );
        }
        return;
      }
      const conversations = activity.request.sources.map((source) => {
        const host = rows.rows.find((row) => row.id === source.hostId)!;
        const fresh = host.updated_at && Date.now() - host.updated_at.getTime() < 90000;
        const turn = fresh
          ? host.snapshot?.turns.find((turn) => key(turn) === key(source))
          : undefined;
        const registeredAt =
          activity.request.sourcesRegisteredAt?.[sourceIdentity(source)] ??
          activity.created_at.getTime();
        const awaitingFirstReport = !turn && Date.now() - registeredAt < 90000;
        const state = expired
          ? "stopped"
          : (turn?.state ?? (awaitingFirstReport ? "running" : "stopped"));
        return {
          id: source.displayId,
          state,
          ...(turn?.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
          ...(turn?.usageLimitResetAt !== undefined
            ? { usageLimitResetAt: turn.usageLimitResetAt }
            : {}),
        };
      });
      const { ongoing, content } = liveActivityContent(conversations);
      const fingerprint = JSON.stringify(content);
      if (
        ongoing &&
        fingerprint === activity.last_payload &&
        now - Number(activity.last_timestamp) < 30
      ) {
        await db.query(
          "UPDATE live_activities SET dirty=false,next_attempt_at=now()+interval '5 seconds' WHERE id=$1",
          [id],
        );
        return;
      }
      const timestamp = Math.max(now, Number(activity.last_timestamp) + 1);
      const event = ongoing ? "update" : "end";
      const result = await options.send({
        environment: activity.request.environment,
        token: activity.request.token,
        activityId: id,
        timestamp,
        event,
        contentState: { ...content, updatedAt: timestamp - swiftEpoch },
      });
      if (result === "invalid-token" || (result === "delivered" && event === "end")) {
        await stop();
        return;
      }
      if (result === "delivered") {
        await db.query(
          `UPDATE live_activities SET dirty=false,attempts=0,last_payload=$2,last_timestamp=$3,next_attempt_at=now()+interval '30 seconds' WHERE id=$1`,
          [id, fingerprint, timestamp],
        );
      } else {
        const attempts = activity.attempts + 1;
        if (attempts >= 8) {
          await stop();
          return;
        }
        await db.query(
          `UPDATE live_activities SET attempts=$2,last_timestamp=$3,next_attempt_at=now()+($4*interval '1 second') WHERE id=$1`,
          [id, attempts, timestamp, Math.min(300, 2 ** attempts)],
        );
      }
    });
  }

  let flushing: Promise<void> | undefined;
  function flush(): Promise<void> {
    if (flushing) return flushing;
    flushing = (async () => {
      const due = await pool.query<{ id: string; user_id: string; org_id: string }>(
        `SELECT id,user_id,org_id FROM live_activities WHERE NOT ended AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 32`,
      );
      for (const activity of due.rows) {
        const { id } = activity;
        try {
          await deliver(activity);
        } catch {
          // A failed membership lookup or transient database/send failure for one
          // account must not starve other recipients. Keep data out of logs.
          await pool.query(
            "UPDATE live_activities SET next_attempt_at=now()+interval '30 seconds' WHERE id=$1",
            [id],
          );
        }
      }
    })().finally(() => {
      flushing = undefined;
    });
    return flushing;
  }
  /**
   * Retention, a day past expiry or the last host report. Not part of the
   * 5 s push sweep: these rows are long dead, so the 30 s maintenance sweep
   * removes them without two extra statements every few seconds.
   */
  async function prune(): Promise<void> {
    await pool.query("DELETE FROM live_activities WHERE expires_at<now()-interval '1 day'");
    await pool.query("DELETE FROM live_activity_hosts WHERE updated_at<now()-interval '1 day'");
  }
  return {
    register,
    registerNotification,
    remove,
    removeNotifications,
    watches,
    publish,
    flush,
    prune,
  };
}
export type LiveActivityService = ReturnType<typeof createLiveActivityService>;
