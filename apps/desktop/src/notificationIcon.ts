// FILE: notificationIcon.ts
// Purpose: Accept a renderer-supplied notification picture (a mate's mascot) only as a bounded
//          PNG data URL, so the IPC payload cannot point the main process at files or URLs.
// Layer: Desktop main process
// Exports: readNotificationIconDataUrl, MAX_NOTIFICATION_ICON_DATA_URL_LENGTH

const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

/** A 256 px mascot is well under this; anything larger is not a notification icon. */
export const MAX_NOTIFICATION_ICON_DATA_URL_LENGTH = 512 * 1024;

/** The PNG data URL in `value`, or null when it is anything else. */
export function readNotificationIconDataUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_NOTIFICATION_ICON_DATA_URL_LENGTH) {
    return null;
  }
  return PNG_DATA_URL.test(value) ? value : null;
}
