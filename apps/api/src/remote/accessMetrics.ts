import { AccountErrorCode } from "@synara/contracts";
import type { Context, MiddlewareHandler } from "hono";

const stages = new Map([
  ["POST /api/v1/auth/refresh", "refresh"],
  ["POST /api/v1/devices", "register_device"],
  ["POST /api/v1/hosts/:id/pairing-codes", "publish_code"],
  ["POST /api/v1/remote/pairing-codes/redeem", "redeem_code"],
  ["GET /api/v1/hosts/:id/authorization", "authorize_host"],
  ["POST /api/v1/hosts/:id/grant", "grant"],
  ["POST /api/v1/hosts/grants", "batch_grant"],
  ["POST /api/v1/hosts/:id/tunnel", "provision_tunnel"],
  ["GET /api/v1/remote/entitlement", "entitlement"],
]);

const outcomes = [
  ...AccountErrorCode.literals,
  "cloudflare_rate_limited",
  "cloudflare_error",
  "identity_rate_limited",
  "identity_unavailable",
  "owner_not_member",
  "partial_grant",
  "no_grants",
] as const;
export type AccessOutcome = (typeof outcomes)[number];
const requestOutcomes = new WeakMap<Context, AccessOutcome>();

export function markAccessOutcome(c: Context, outcome: AccessOutcome) {
  if (outcomes.includes(outcome)) requestOutcomes.set(c, outcome);
}

type Row = {
  stage: string;
  status: number;
  outcome: AccessOutcome | "ok" | "other_error";
  count: number;
  over2s: number;
};

export function createAccessMetrics(now = () => performance.now()) {
  const rows = new Map<string, Row>();
  let started = now();

  const middleware: MiddlewareHandler = async (c, next) => {
    const start = now();
    await next();
    const stage = stages.get(`${c.req.method} ${c.req.routePath}`);
    if (!stage) return;
    const status = c.res.status;
    const outcome = requestOutcomes.get(c) ?? (c.res.ok ? "ok" : "other_error");
    const key = `${stage}:${status}:${outcome}`;
    let row = rows.get(key);
    if (!row) {
      row = { stage, status, outcome, count: 0, over2s: 0 };
      rows.set(key, row);
    }
    row.count++;
    if (now() - start > 2_000) row.over2s++;
  };

  function flush(write: (line: string) => void = console.log) {
    const end = now();
    const windowMs = Math.round(end - started);
    started = end;
    if (!rows.size) return;
    const report = { event: "remote_access", windowMs, rows: [...rows.values()] };
    rows.clear();
    write(JSON.stringify(report));
  }

  return { middleware, flush };
}
