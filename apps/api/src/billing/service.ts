import type {
  AccountBillingEnvironment,
  AccountBillingInterval,
  AccountBillingStatus,
  AccountBillingRedirect,
} from "@synara/contracts";
import type pg from "pg";
import type { ComplimentaryAccess } from "../config";
import { createHash, randomUUID } from "node:crypto";
import {
  BillingCatalogUnavailableError,
  BillingCheckoutNotCreatedError,
  type BillingCheckout,
} from "./polar";
import type { BillingProvider, BillingSnapshot } from "./polar";
import type { StoredBillingAccess } from "./accessPolicy";

export class BillingError extends Error {
  constructor(
    readonly status: 400 | 409 | 503,
    message: string,
  ) {
    super(message);
  }
}
export const BILLING_UNAVAILABLE: AccountBillingStatus = {
  provider: "polar",
  environment: "sandbox",
  available: false,
  access: "none",
  subscriptionStatus: null,
  validUntil: null,
  cancelAtPeriodEnd: false,
  checkedAt: null,
  canCheckout: false,
  canManage: false,
  plans: [],
};
type Row = {
  user_id: string;
  customer_id: string | null;
  product_ids: string[];
  access_granted: boolean;
  subscription_status: string | null;
  valid_until: Date | null;
  cancel_at_period_end: boolean;
  has_subscription: boolean;
  checked_at: Date | null;
  checkout_id: string | null;
  checkout_attempt_id: string | null;
  checkout_product_id: string | null;
  checkout_url: string | null;
  checkout_interval: AccountBillingInterval | null;
  checkout_expires_at: Date | null;
  deleted_at: Date | null;
};

/** Kept below REMOTE_BILLING_MAX_STATUS_AGE_MS in accessPolicy.ts: a longer reuse would become billing_unavailable there. */
const ACCESS_REUSE_MS = 30_000;

type AccessRow = Pick<Row, "access_granted" | "checked_at" | "valid_until">;
type BillingAccess = Pick<
  AccountBillingStatus,
  "available" | "access" | "checkedAt" | "validUntil"
>;

function isAccessReusable(row: AccessRow, now: number): boolean {
  const age = row.checked_at ? now - row.checked_at.getTime() : Infinity;
  return (
    age >= 0 && age <= ACCESS_REUSE_MS && (!row.valid_until || row.valid_until.getTime() > now)
  );
}

type SnapshotScope = Pick<Row, "product_ids" | "checkout_attempt_id" | "checkout_product_id">;
type Probe = AccessRow & { present: boolean; pending_webhook: boolean; deleting: boolean };
type LedgerProbe = Probe & SnapshotScope;

function isProbeReusable(probe: Probe, now: number): boolean {
  return probe.present && !probe.deleting && !probe.pending_webhook && isAccessReusable(probe, now);
}

type RefreshRow = AccessRow &
  SnapshotScope &
  Pick<Row, "customer_id" | "subscription_status" | "cancel_at_period_end" | "has_subscription">;

function isUnchangedSince(row: RefreshRow, before: LedgerProbe): boolean {
  return (
    (row.checked_at?.getTime() ?? null) === (before.checked_at?.getTime() ?? null) &&
    JSON.stringify(row.product_ids) === JSON.stringify(before.product_ids ?? []) &&
    row.checkout_attempt_id === before.checkout_attempt_id &&
    row.checkout_product_id === before.checkout_product_id
  );
}

function serializeAccess(row: AccessRow): BillingAccess {
  return {
    available: true,
    access: row.access_granted ? "granted" : "none",
    checkedAt: row.checked_at?.toISOString() ?? null,
    validUntil: row.valid_until?.toISOString() ?? null,
  };
}

function serialize(
  row: RefreshRow,
  plans: AccountBillingStatus["plans"],
  environment: AccountBillingEnvironment,
): AccountBillingStatus {
  return {
    provider: "polar",
    environment,
    available: true,
    access: row.access_granted ? "granted" : "none",
    subscriptionStatus: row.subscription_status,
    validUntil: row.valid_until?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    checkedAt: row.checked_at?.toISOString() ?? null,
    canCheckout: plans.length > 0 && !row.has_subscription && !row.access_granted,
    canManage: row.customer_id !== null,
    plans,
  };
}

export function createBillingService(options: {
  pool: pg.Pool;
  provider: BillingProvider;
  complimentaryAccess?: ComplimentaryAccess;
}) {
  const { pool, provider, complimentaryAccess } = options;
  function effectiveAccess<T extends Pick<AccessRow, "access_granted" | "valid_until">>(
    userId: string,
    row: T,
  ): T {
    if (!complimentaryAccess || row.access_granted) return row;
    const expiresAt = complimentaryAccess.get(createHash("sha256").update(userId).digest("hex"));
    if (!expiresAt || expiresAt.getTime() <= Date.now()) return row;
    return { ...row, access_granted: true, valid_until: expiresAt };
  }
  let initialization: Promise<void> | undefined;
  function initialize(): Promise<void> {
    if (!initialization) {
      initialization = (async () => {
        // Rows that predate production support claim sandbox; the singleton claim is atomic if two environments start together.
        await pool.query(
          `INSERT INTO billing_environment(id,environment)
          SELECT 1,CASE WHEN EXISTS(SELECT 1 FROM billing_accounts)
            OR EXISTS(SELECT 1 FROM billing_webhook_events) THEN 'sandbox' ELSE $1 END
          ON CONFLICT(id) DO NOTHING`,
          [provider.environment],
        );
        const { rows } = await pool.query<{ environment: AccountBillingEnvironment }>(
          "SELECT environment FROM billing_environment WHERE id=1",
        );
        if (rows[0]?.environment !== provider.environment)
          throw new BillingError(503, "Billing is unavailable for this configuration");
      })().catch((error) => {
        initialization = undefined;
        throw error;
      });
    }
    return initialization;
  }
  async function withAccount<T>(
    userId: string,
    action: (client: pg.PoolClient, row: Row) => Promise<T>,
    optimistic?: { before: LedgerProbe; apply: (client: pg.PoolClient) => Promise<T> },
  ) {
    await initialize();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `billing:${userId}`,
      ]);
      // Presence is only a hint; recheck erasure under the same advisory lock as account deletion.
      let row: Row | undefined;
      if (optimistic?.before.present) {
        const { before } = optimistic;
        const match = await client.query(
          `SELECT 1 FROM billing_accounts WHERE user_id=$1 AND deleted_at IS NULL
           AND date_trunc('milliseconds', checked_at) IS NOT DISTINCT FROM $2::timestamptz
           AND product_ids=$3::jsonb
           AND checkout_attempt_id IS NOT DISTINCT FROM $4
           AND checkout_product_id IS NOT DISTINCT FROM $5
           AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id=$1)
           FOR UPDATE`,
          [
            userId,
            before.checked_at,
            JSON.stringify(before.product_ids),
            before.checkout_attempt_id,
            before.checkout_product_id,
          ],
        );
        if (match.rowCount === 1) {
          const result = await optimistic.apply(client);
          await client.query("COMMIT");
          return result;
        }
        const { rows } = await client.query<Row>(
          `SELECT * FROM billing_accounts WHERE user_id=$1
           AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id=$1)
           FOR UPDATE`,
          [userId],
        );
        row = rows[0];
      }
      if (!row) {
        await client.query(
          `INSERT INTO billing_accounts(user_id,deleted_at)
          SELECT $1, (SELECT requested_at FROM account_deletions WHERE user_id=$1)
          ON CONFLICT(user_id) DO UPDATE SET deleted_at=coalesce(billing_accounts.deleted_at,excluded.deleted_at)`,
          [userId],
        );
        const { rows } = await client.query<Row>(
          "SELECT * FROM billing_accounts WHERE user_id=$1 FOR UPDATE",
          [userId],
        );
        row = rows[0]!;
      }
      const result = await action(client, row);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async function reconcile(client: pg.PoolClient, userId: string): Promise<Row> {
    const existing = await client.query<Row>("SELECT * FROM billing_accounts WHERE user_id=$1", [
      userId,
    ]);
    const state: BillingSnapshot | null = await provider.state(
      userId,
      existing.rows[0]!.product_ids,
    );
    return applySnapshot(client, userId, existing.rows[0]!, state, new Date());
  }
  async function applySnapshot<T extends SnapshotScope>(
    client: pg.PoolClient,
    userId: string,
    existing: T,
    state: BillingSnapshot | null,
    checkedAt: Date,
  ) {
    const products = [...new Set([...existing.product_ids, ...(state?.productIds ?? [])])];
    const settled =
      state?.settledCheckoutAttempts.some(
        (attempt) =>
          attempt.attemptId === existing.checkout_attempt_id &&
          attempt.productId === existing.checkout_product_id,
      ) ?? false;
    const updated = {
      ...existing,
      access_granted: state?.accessGranted ?? false,
      checked_at: checkedAt,
      customer_id: state?.customerId ?? null,
      subscription_status: state?.subscriptionStatus ?? null,
      cancel_at_period_end: state?.cancelAtPeriodEnd ?? false,
      has_subscription: state?.hasSubscription ?? false,
      product_ids: products,
      ...(settled
        ? {
            checkout_id: null,
            checkout_attempt_id: null,
            checkout_product_id: null,
            checkout_interval: null,
            checkout_url: null,
            checkout_expires_at: null,
          }
        : {}),
    };
    const { rows } = await client.query<Pick<Row, "valid_until">>(
      `UPDATE billing_accounts SET customer_id=$2,
      access_granted=$3, subscription_status=$4, valid_until=$5, cancel_at_period_end=$6,
      has_subscription=$7, checked_at=$10, product_ids=$8::jsonb,
      checkout_id=CASE WHEN $9 THEN NULL ELSE checkout_id END,
      checkout_attempt_id=CASE WHEN $9 THEN NULL ELSE checkout_attempt_id END,
      checkout_product_id=CASE WHEN $9 THEN NULL ELSE checkout_product_id END,
      checkout_interval=CASE WHEN $9 THEN NULL ELSE checkout_interval END,
      checkout_url=CASE WHEN $9 THEN NULL ELSE checkout_url END,
      checkout_expires_at=CASE WHEN $9 THEN NULL ELSE checkout_expires_at END
      WHERE user_id=$1 AND deleted_at IS NULL RETURNING valid_until`,
      [
        userId,
        updated.customer_id,
        updated.access_granted,
        updated.subscription_status,
        state?.validUntil ?? null,
        updated.cancel_at_period_end,
        updated.has_subscription,
        JSON.stringify(products),
        settled,
        checkedAt,
      ],
    );
    if (!rows[0]) throw new BillingError(409, "This account is being deleted");
    return { ...updated, valid_until: rows[0].valid_until };
  }
  async function readProbe(userId: string, detail: boolean) {
    type Fields = [
      present: boolean,
      granted: boolean | null,
      checked: string | null,
      until: string | null,
      pendingWebhook: boolean,
      deleting: boolean,
    ];
    const scopeColumns = detail
      ? `, json_build_object(
          'product_ids', coalesce(b.product_ids, '[]'::jsonb),
          'checkout_attempt_id', b.checkout_attempt_id,
          'checkout_product_id', b.checkout_product_id
        ) AS scope`
      : "";
    const { rows } = await pool.query<{ flags: Fields; scope?: SnapshotScope }>(
      `SELECT json_build_array(
        b.user_id IS NOT NULL, b.access_granted, b.checked_at, b.valid_until,
        EXISTS(SELECT 1 FROM billing_webhook_events WHERE user_id=$1 AND handled_at IS NULL),
        b.deleted_at IS NOT NULL OR EXISTS(SELECT 1 FROM account_deletions WHERE user_id=$1)
      ) AS flags${scopeColumns}
      FROM (SELECT $1::text AS user_id) AS u LEFT JOIN billing_accounts AS b ON b.user_id=u.user_id`,
      [userId],
    );
    const { flags, scope } = rows[0]!;
    const [present, granted, checked, until, pending_webhook, deleting] = flags;
    const probe: Probe = {
      present,
      access_granted: granted === true,
      pending_webhook,
      deleting,
      checked_at: checked === null ? null : new Date(checked),
      valid_until: until === null ? null : new Date(until),
    };
    return { probe, scope };
  }
  async function probeLedger(userId: string): Promise<LedgerProbe> {
    const { probe, scope } = await readProbe(userId, true);
    if (!scope) throw new BillingError(503, "Billing state unavailable");
    return { ...probe, ...scope };
  }
  async function refresh(
    userId: string,
    before: LedgerProbe,
    allowReuse: boolean,
  ): Promise<RefreshRow> {
    const decideLocked = async (client: pg.PoolClient, row: Row) => {
      assertAvailable(row);
      if (allowReuse && isAccessReusable(row, Date.now())) {
        const pending = await client.query(
          "SELECT 1 FROM billing_webhook_events WHERE user_id=$1 AND handled_at IS NULL LIMIT 1",
          [userId],
        );
        if (pending.rows.length === 0) return row;
      }
      return reconcile(client, userId);
    };
    if (before.deleting) return withAccount(userId, decideLocked);
    const state = await provider.state(userId, before.product_ids ?? []);
    const checkedAt = new Date();
    return withAccount<RefreshRow>(
      userId,
      async (client, row) => {
        assertAvailable(row);
        return isUnchangedSince(row, before)
          ? applySnapshot(client, userId, row, state, checkedAt)
          : decideLocked(client, row);
      },
      {
        before,
        apply: (client) => applySnapshot(client, userId, before, state, checkedAt),
      },
    );
  }
  type StatusBatch = { started: boolean; row?: RefreshRow };
  const refreshQueue = new Map<string, { done: Promise<void>; status: StatusBatch | undefined }>();
  async function oneAtATime<T>(
    userId: string,
    run: () => Promise<T>,
    status?: StatusBatch,
  ): Promise<T> {
    const previous = refreshQueue.get(userId);
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turn = { done, status };
    refreshQueue.set(userId, turn);
    try {
      if (previous) await previous.done;
      return await run();
    } finally {
      release();
      if (refreshQueue.get(userId) === turn) refreshQueue.delete(userId);
    }
  }
  function queuedAccount<T>(
    userId: string,
    action: (client: pg.PoolClient, row: Row) => Promise<T>,
  ): Promise<T> {
    return oneAtATime(userId, () => withAccount(userId, action));
  }
  function assertAvailable(row: Pick<Row, "deleted_at">) {
    if (row.deleted_at) throw new BillingError(409, "This account is being deleted");
  }
  let catalog: ReturnType<BillingProvider["plans"]> | undefined;
  async function statusPlans() {
    try {
      if (catalog) return await catalog.catch(() => provider.plans());
      catalog = provider.plans().finally(() => {
        catalog = undefined;
      });
      return await catalog;
    } catch (error) {
      if (error instanceof BillingCatalogUnavailableError) return [];
      throw error;
    }
  }

  function freshStatus(userId: string): Promise<RefreshRow> {
    const tail = refreshQueue.get(userId)?.status;
    const batch: StatusBatch = tail && !tail.started ? tail : { started: false };
    return oneAtATime(
      userId,
      async () => {
        const before = await probeLedger(userId);
        const shared = batch.row;
        if (
          shared &&
          isProbeReusable(before, Date.now()) &&
          isUnchangedSince(shared, before) &&
          shared.access_granted === before.access_granted &&
          shared.valid_until?.getTime() === before.valid_until?.getTime()
        )
          return shared;
        delete batch.row;
        batch.started = true;
        const row = await refresh(userId, before, false);
        if (!before.pending_webhook && !before.checkout_attempt_id) batch.row = row;
        return row;
      },
      batch,
    );
  }

  /** Users without a usable ledger row are absent from the map. */
  async function readStoredAccess(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, StoredBillingAccess>> {
    await initialize();
    const { rows } = await pool.query<
      Pick<Row, "access_granted" | "valid_until"> & { user_id: string }
    >(
      `SELECT user_id, access_granted, valid_until FROM billing_accounts b
         WHERE user_id = ANY($1::text[]) AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = b.user_id)`,
      [userIds],
    );
    return new Map(
      rows.map((row) => {
        const effective = effectiveAccess(row.user_id, row);
        return [
          row.user_id,
          {
            accessGranted: effective.access_granted,
            validUntil: effective.valid_until?.toISOString() ?? null,
          },
        ];
      }),
    );
  }

  return {
    initialize,
    canSwitchPlan: (userId: string) => provider.canSwitchPlan?.(userId) ?? false,
    async status(userId: string, view?: "entitlement"): Promise<AccountBillingStatus> {
      await initialize();
      const plans = view === "entitlement" ? [] : await statusPlans();
      return serialize(
        effectiveAccess(userId, await freshStatus(userId)),
        plans,
        provider.environment,
      );
    },
    async access(userId: string): Promise<BillingAccess> {
      // The erasure fence is also read from account_deletions, because the locked path's upsert is what copies it into deleted_at.
      await initialize();
      const { probe: stored } = await readProbe(userId, false);
      if (isProbeReusable(stored, Date.now()))
        return serializeAccess(effectiveAccess(userId, stored));
      return oneAtATime(userId, async () => {
        const current = await probeLedger(userId);
        if (isProbeReusable(current, Date.now()))
          return serializeAccess(effectiveAccess(userId, current));
        return serializeAccess(effectiveAccess(userId, await refresh(userId, current, true)));
      });
    },
    async storedAccess(userId: string): Promise<StoredBillingAccess | null> {
      return (await readStoredAccess([userId])).get(userId) ?? null;
    },
    storedAccessByUser: readStoredAccess,
    async checkout(
      userId: string,
      email: string,
      interval: AccountBillingInterval,
      ip?: string,
    ): Promise<AccountBillingRedirect> {
      await initialize();
      await provider.plans();
      const prepared = await queuedAccount(userId, async (client, row) => {
        assertAvailable(row);
        const current = await reconcile(client, userId);
        if (current.has_subscription || effectiveAccess(userId, current).access_granted)
          throw new BillingError(409, "Manage your existing subscription instead");
        if (current.checkout_attempt_id) {
          if (!current.checkout_interval || !current.checkout_product_id)
            throw new BillingError(409, "A checkout for another plan is still being verified");
          const found = await provider.recoverCheckout(
            userId,
            current.checkout_attempt_id,
            current.checkout_product_id,
            current.checkout_id ?? undefined,
            interval,
          );
          if (!found)
            throw new BillingError(
              409,
              "Your earlier checkout is still being verified. Try again later; do not start another purchase",
            );
          if (found.status === "succeeded")
            throw new BillingError(
              409,
              "Your payment is being synchronized. Refresh the subscription status",
            );
          if (found.status === "open" || found.status === "confirmed") {
            if (found.productId !== provider.productId(interval))
              throw new BillingError(409, "A checkout for another plan is still being verified");
            if (found.status === "open" && !(Date.parse(found.expiresAt) > Date.now()))
              throw new BillingError(409, "Your earlier checkout is still being verified");
            await client.query(
              "UPDATE billing_accounts SET checkout_id=$2,checkout_url=$3,checkout_expires_at=$4 WHERE user_id=$1 AND checkout_attempt_id=$5",
              [userId, found.checkoutId, found.url, found.expiresAt, current.checkout_attempt_id],
            );
            return { kind: "existing" as const, url: found.url };
          }
          if (found.status !== "failed" && found.status !== "expired")
            throw new BillingError(409, "Your earlier checkout is still being verified");
        } else if (current.checkout_url) {
          throw new BillingError(
            409,
            "An earlier checkout requires verification before another purchase",
          );
        }
        await provider.preflightCheckout(userId, current.product_ids);
        const attemptId = randomUUID();
        const productId = provider.productId(interval);
        await client.query(
          "UPDATE billing_accounts SET checkout_id=NULL,checkout_attempt_id=$2,checkout_product_id=$3,checkout_interval=$4,checkout_url=NULL,checkout_expires_at=NULL,product_ids=$5::jsonb WHERE user_id=$1",
          [
            userId,
            attemptId,
            productId,
            interval,
            JSON.stringify([...new Set([...current.product_ids, productId])]),
          ],
        );
        return { kind: "new" as const, attemptId };
      });
      if (prepared.kind === "existing")
        return { url: prepared.url, environment: provider.environment };
      // The fence is already committed; a timeout or failed local write cannot roll it back and authorize a duplicate vendor POST.
      let checkout: BillingCheckout;
      try {
        checkout = await provider.checkout(userId, email, interval, prepared.attemptId, ip);
      } catch (error) {
        if (!(error instanceof BillingCheckoutNotCreatedError)) throw error;
        await queuedAccount(userId, async (client) => {
          await client.query(
            "UPDATE billing_accounts SET checkout_id=NULL,checkout_attempt_id=NULL,checkout_product_id=NULL,checkout_interval=NULL,checkout_url=NULL,checkout_expires_at=NULL WHERE user_id=$1 AND checkout_attempt_id=$2",
            [userId, prepared.attemptId],
          );
        });
        throw new BillingError(
          400,
          "The checkout could not validate your account details. Check your account information before trying again",
        );
      }
      return queuedAccount(userId, async (client, row) => {
        assertAvailable(row);
        if (row.checkout_attempt_id !== prepared.attemptId)
          throw new BillingError(409, "Billing changed. Refresh the subscription status");
        await client.query(
          "UPDATE billing_accounts SET checkout_url=$2,checkout_expires_at=$3,checkout_id=$5 WHERE user_id=$1 AND checkout_attempt_id=$4",
          [userId, checkout.url, checkout.expiresAt, prepared.attemptId, checkout.checkoutId],
        );
        return { url: checkout.url, environment: provider.environment };
      });
    },
    async portal(userId: string): Promise<AccountBillingRedirect> {
      return queuedAccount(userId, async (client, row) => {
        assertAvailable(row);
        const current = await reconcile(client, userId);
        if (!current.customer_id)
          throw new BillingError(409, "No billing customer exists for this account");
        return { url: await provider.portal(userId), environment: provider.environment };
      });
    },
    async webhook(body: string, headers: Record<string, string>) {
      await initialize();
      let event: Awaited<ReturnType<BillingProvider["verify"]>>;
      try {
        event = await provider.verify(body, headers);
      } catch {
        throw new BillingError(400, "Invalid Polar webhook");
      }
      if (!event) return;
      let userId = event.userId;
      if (!userId && event.customerId) {
        const mapped = await pool.query<{ user_id: string }>(
          "SELECT user_id FROM billing_accounts WHERE customer_id=$1",
          [event.customerId],
        );
        userId = mapped.rows[0]?.user_id;
      }
      if (!userId) return;
      await pool.query(
        "INSERT INTO billing_webhook_events(event_id,user_id) VALUES($1,$2) ON CONFLICT(event_id) DO NOTHING",
        [event.eventId, userId],
      );
    },
    async flush() {
      await initialize();
      const { rows } = await pool.query<{ user_id: string }>(
        "SELECT DISTINCT user_id FROM billing_webhook_events WHERE handled_at IS NULL AND next_attempt_at <= now() LIMIT 10",
      );
      for (const { user_id: userId } of rows) {
        try {
          await queuedAccount(userId, async (client, row) => {
            const pending = await client.query<{ event_id: string }>(
              "SELECT event_id FROM billing_webhook_events WHERE user_id=$1 AND handled_at IS NULL AND next_attempt_at <= now() LIMIT 100 FOR UPDATE",
              [userId],
            );
            if (pending.rows.length === 0) return;
            if (row.deleted_at) await provider.cancelRenewals(userId, row.product_ids);
            else await reconcile(client, userId);
            await client.query(
              "UPDATE billing_webhook_events SET handled_at=now() WHERE event_id=ANY($1::text[])",
              [pending.rows.map((event) => event.event_id)],
            );
          });
        } catch {
          await pool.query(
            "UPDATE billing_webhook_events SET next_attempt_at=now()+interval '1 minute' WHERE user_id=$1 AND handled_at IS NULL",
            [userId],
          );
          console.warn("[api] Billing reconciliation remains queued");
        }
      }
      await pool.query(
        "DELETE FROM billing_webhook_events WHERE handled_at < now()-interval '30 days'",
      );
    },
    async cleanupDeletedAccount(userId: string) {
      await queuedAccount(userId, async (client, row) => {
        if (!row.deleted_at) throw new BillingError(409, "Account erasure was not requested");
        if (row.checkout_attempt_id) {
          if (!row.checkout_product_id)
            throw new BillingError(
              409,
              "An earlier checkout is awaiting verification before erasure",
            );
          const checkout = await provider.recoverCheckout(
            userId,
            row.checkout_attempt_id,
            row.checkout_product_id,
            row.checkout_id ?? undefined,
          );
          if (checkout?.status !== "failed" && checkout?.status !== "expired") {
            const state = await provider.state(userId, row.product_ids);
            if (
              !state?.settledCheckoutAttempts.some(
                (attempt) =>
                  attempt.attemptId === row.checkout_attempt_id &&
                  attempt.productId === row.checkout_product_id,
              )
            )
              throw new BillingError(
                409,
                "An earlier checkout is awaiting verification before erasure",
              );
          }
        } else if (row.checkout_url) {
          throw new BillingError(
            409,
            "An earlier checkout is awaiting verification before erasure",
          );
        }
        await provider.cancelRenewals(userId, row.product_ids);
        await client.query(
          "UPDATE billing_accounts SET customer_id=NULL, access_granted=false, subscription_status=NULL, valid_until=NULL, cancel_at_period_end=false, has_subscription=false, checked_at=NULL,checkout_id=NULL,checkout_url=NULL,checkout_interval=NULL,checkout_expires_at=NULL,checkout_attempt_id=NULL,checkout_product_id=NULL WHERE user_id=$1",
          [userId],
        );
      });
    },
  };
}
export type BillingService = ReturnType<typeof createBillingService>;
