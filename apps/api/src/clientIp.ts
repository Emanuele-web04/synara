import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

export type ClientIpSource = {
  forwardedFor: string | undefined;
  remoteAddress: () => string | undefined;
};

/** Default 0: a nonzero default lets callers mint rate-limit buckets by forging x-forwarded-for; proxies opt in. */
export const DEFAULT_TRUSTED_PROXY_HOPS = 0;

/** Only the rightmost trusted-hop entries were written by trusted proxies; the leftmost is client-chosen and would give a bucket per request. */
export function resolveClientIp(source: ClientIpSource, trustedProxyHops: number): string {
  const hops = Number.isInteger(trustedProxyHops) && trustedProxyHops > 0 ? trustedProxyHops : 0;

  if (hops > 0 && source.forwardedFor !== undefined) {
    const entries = source.forwardedFor
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const candidate = entries[entries.length - hops];
    if (candidate) return candidate;
  }

  const remote = source.remoteAddress()?.trim();
  if (remote) return remote;

  return "unknown";
}

export function clientIp(c: Context, trustedProxyHops: number): string {
  return resolveClientIp(
    {
      forwardedFor: c.req.header("x-forwarded-for"),
      // Reaches into the Node socket, which a synthetic app.request() context lacks; a missing address must degrade, not throw.
      remoteAddress: () => {
        try {
          return getConnInfo(c).remote.address;
        } catch {
          return undefined;
        }
      },
    },
    trustedProxyHops,
  );
}

export function resolveTrustedProxyHops(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) return DEFAULT_TRUSTED_PROXY_HOPS;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || String(parsed) !== value.trim()) {
    return DEFAULT_TRUSTED_PROXY_HOPS;
  }
  return parsed;
}

/** Allowlist of IP-literal characters: the value comes from a client-controllable header, so non-address text is dropped. */
export function sanitizeForwardableIp(ip: string): string | undefined {
  if (ip === "unknown") return undefined;
  if (ip.length > 45) return undefined;
  return /^[0-9A-Fa-f:.]+$/.test(ip) ? ip : undefined;
}

const MAX_FORWARDED_USER_AGENT_LENGTH = 256;

export function sanitizeForwardableUserAgent(userAgent: string | undefined): string | undefined {
  const trimmed = userAgent?.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_FORWARDED_USER_AGENT_LENGTH);
}
