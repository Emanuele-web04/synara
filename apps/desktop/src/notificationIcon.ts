const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export const MAX_NOTIFICATION_ICON_DATA_URL_LENGTH = 512 * 1024;

export function readNotificationIconDataUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_NOTIFICATION_ICON_DATA_URL_LENGTH) {
    return null;
  }
  return PNG_DATA_URL.test(value) ? value : null;
}
