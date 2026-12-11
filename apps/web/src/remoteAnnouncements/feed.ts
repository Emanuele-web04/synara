import { compareVersions } from "~/whatsNew/logic";

// A public, operator-controlled file. No account credentials or app data are sent.
export const ANNOUNCEMENT_FEED_URL =
  "https://raw.githubusercontent.com/Emanuele-web04/synara/main/announcements/desktop.json";
const MAX_FEED_BYTES = 16_384;
const MAX_NOTICES = 20;
const VERSION = /^\d+\.\d+\.\d+$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CHANNELS = ["production", "beta", "remote"] as const;
export type AnnouncementChannel = (typeof CHANNELS)[number];

export interface RemoteAnnouncement {
  id: string;
  title: string;
  message: string;
  url: string;
  expiresAt: string;
  channels: AnnouncementChannel[];
  minVersion?: string;
  maxVersion?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseAnnouncement(value: unknown): RemoteAnnouncement | null {
  if (!isRecord(value)) return null;
  const { id, title, message, url, expiresAt, channels, minVersion, maxVersion } = value;
  if (
    typeof id !== "string" ||
    !ID.test(id) ||
    typeof title !== "string" ||
    title.trim().length === 0 ||
    title.length > 100 ||
    typeof message !== "string" ||
    message.trim().length === 0 ||
    message.length > 300 ||
    typeof url !== "string" ||
    url.length > 2048 ||
    typeof expiresAt !== "string" ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    !Array.isArray(channels) ||
    channels.length === 0 ||
    channels.length > CHANNELS.length ||
    !channels.every((channel) => CHANNELS.includes(channel)) ||
    (minVersion !== undefined && (typeof minVersion !== "string" || !VERSION.test(minVersion))) ||
    (maxVersion !== undefined && (typeof maxVersion !== "string" || !VERSION.test(maxVersion)))
  )
    return null;
  try {
    const link = new URL(url);
    if (
      link.protocol !== "https:" ||
      !["trysynara.com", "www.trysynara.com"].includes(link.hostname) ||
      link.port ||
      link.username ||
      link.password
    )
      return null;
  } catch {
    return null;
  }
  if (
    typeof minVersion === "string" &&
    typeof maxVersion === "string" &&
    compareVersions(minVersion, maxVersion) > 0
  )
    return null;
  return {
    id,
    title: title.trim(),
    message: message.trim(),
    url,
    expiresAt,
    channels,
    ...(typeof minVersion === "string" ? { minVersion } : {}),
    ...(typeof maxVersion === "string" ? { maxVersion } : {}),
  };
}

export function selectRemoteAnnouncement(
  input: unknown,
  channel: AnnouncementChannel,
  version: string,
  seen: readonly string[],
  now: number,
): RemoteAnnouncement | null {
  if (
    !isRecord(input) ||
    input.schemaVersion !== 1 ||
    !Array.isArray(input.announcements) ||
    input.announcements.length > MAX_NOTICES
  )
    return null;
  // Prerelease identifiers select a channel; version bounds compare the numeric base.
  const baseVersion = version.split("-")[0] ?? "";
  if (!VERSION.test(baseVersion)) return null;
  for (const candidate of input.announcements) {
    const notice = parseAnnouncement(candidate);
    if (
      !notice ||
      seen.includes(notice.id) ||
      !notice.channels.includes(channel) ||
      Date.parse(notice.expiresAt) <= now
    )
      continue;
    if (notice.minVersion && compareVersions(baseVersion, notice.minVersion) < 0) continue;
    if (notice.maxVersion && compareVersions(baseVersion, notice.maxVersion) > 0) continue;
    return notice;
  }
  return null;
}

export async function fetchRemoteAnnouncementFeed(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(ANNOUNCEMENT_FEED_URL, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok || !response.body) throw new Error("Announcement feed unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_FEED_BYTES) throw new Error("Announcement feed too large");
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
