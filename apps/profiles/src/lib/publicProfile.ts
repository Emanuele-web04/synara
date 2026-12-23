// Dependency-free: this app deploys to Workers through OpenNext and does not import the Effect-based contracts;
// the shape mirrors PublicProfile in packages/contracts.

import { headers } from "next/headers";

export const ACCOUNT_API_URL = process.env.ACCOUNT_API_URL ?? "https://api.synara.vrbty.dev";

const PROFILE_PROXY_SECRET = process.env.PROFILE_PROXY_SECRET;

export type PublicProfileModelUsage = {
  provider: string;
  model: string;
  reasoning: string | null;
  tokens: number;
  turns: number;
  prompts: number;
};

export type PublicProfileHeatmapDay = {
  day: string;
  tokens: number;
  prompts: number;
};

export type PublicProfile = {
  handle: string;
  displayName: string;
  avatarColor: string;
  themeAccent?: { light: string; dark: string } | null;
  accentColor?: string | null;
  socialLinks?: Partial<Record<"x" | "linkedin" | "github" | "threads" | "youtube", string>> | null;
  avatarUrl?: string | null;
  createdAt: string;
  lifetimeTokens: number;
  lifetimePrompts: number;
  lifetimeTurns: number;
  models: PublicProfileModelUsage[];
  heatmap: PublicProfileHeatmapDay[];
  localToday?: string;
  peakDay: { day: string; tokens: number } | null;
  hours: { hour: number; prompts: number }[];
  currentStreakDays: number;
  longestStreakDays: number;
};

function looksLikeIp(value: string): boolean {
  return value.length <= 45 && /^[0-9A-Fa-f:.]+$/.test(value);
}

/**
 * Profile fetches run server-side, so without the viewer IP the API sees one caller and throttles all visitors together;
 * rate-limit keying only, never authentication.
 */
async function viewerIp(): Promise<string | null> {
  let incoming: Awaited<ReturnType<typeof headers>>;
  try {
    incoming = await headers();
  } catch {
    return null;
  }
  // Cloudflare overwrites this at ingress. Never sign a caller-supplied
  // x-forwarded-for/x-real-ip value with our trusted proxy secret.
  const candidate = incoming.get("cf-connecting-ip")?.trim();
  return candidate && looksLikeIp(candidate) ? candidate : null;
}

export async function fetchPublicHandles(): Promise<string[]> {
  if (!PROFILE_PROXY_SECRET) throw new Error("PROFILE_PROXY_SECRET is not configured");
  const response = await fetch(`${ACCOUNT_API_URL}/api/v1/profiles`, {
    headers: { "x-synara-proxy-secret": PROFILE_PROXY_SECRET },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Profile directory request failed with ${response.status}`);
  return ((await response.json()) as { handles: string[] }).handles;
}

export async function fetchPublicProfile(handle: string): Promise<PublicProfile | null> {
  const ip = await viewerIp();
  const headers = {
    ...(ip ? { "x-synara-viewer-ip": ip } : {}),
    ...(PROFILE_PROXY_SECRET ? { "x-synara-proxy-secret": PROFILE_PROXY_SECRET } : {}),
  };
  const response = await fetch(`${ACCOUNT_API_URL}/api/v1/profiles/${encodeURIComponent(handle)}`, {
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    // Publication can be revoked at any time. A stale cache entry must not
    // keep exposing a profile after the account API makes it private.
    cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Profile request failed with ${response.status}`);
  return (await response.json()) as PublicProfile;
}
