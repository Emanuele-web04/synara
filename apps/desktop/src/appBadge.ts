export const MAX_APP_BADGE_COUNT = 99;

export function parseAttentionBadgeCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.min(Math.max(0, Math.floor(raw)), MAX_APP_BADGE_COUNT);
}

/** One badge for both sources, capped like the notification count. */
export function resolveAppBadgeCount(unreadNotifications: number, attention: number): number {
  return Math.min(unreadNotifications + attention, MAX_APP_BADGE_COUNT);
}
