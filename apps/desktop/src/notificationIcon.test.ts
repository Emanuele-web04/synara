import { describe, expect, it } from "vitest";

import {
  MAX_NOTIFICATION_ICON_DATA_URL_LENGTH,
  readNotificationIconDataUrl,
} from "./notificationIcon";

describe("readNotificationIconDataUrl", () => {
  it("accepts a base64 PNG data URL", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    expect(readNotificationIconDataUrl(icon)).toBe(icon);
  });

  it("rejects paths, remote URLs, other image types and non-strings", () => {
    for (const value of [
      "/etc/passwd",
      "file:///tmp/icon.png",
      "https://example.com/icon.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:image/png;base64,abc def",
      42,
      undefined,
    ]) {
      expect(readNotificationIconDataUrl(value)).toBeNull();
    }
  });

  it("rejects a payload over the size cap", () => {
    const prefix = "data:image/png;base64,";
    const tooLarge = prefix + "A".repeat(MAX_NOTIFICATION_ICON_DATA_URL_LENGTH - prefix.length + 4);
    expect(readNotificationIconDataUrl(tooLarge)).toBeNull();
  });
});
