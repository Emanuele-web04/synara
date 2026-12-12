import { describe, expect, it } from "vitest";

import {
  base64UrlDecodeUtf8,
  base64UrlEncode,
  deriveAuthClientMetadata,
  isLegacyDesktopSessionCookieName,
  resolveSessionCookieName,
  signPayload,
  timingSafeEqualBase64Url,
} from "./utils";

describe("auth utils", () => {
  it("resolves a stable web cookie name", () => {
    expect(resolveSessionCookieName({ mode: "web", port: 3773 })).toBe("synara_session");
  });

  // A desktop host listens on an ephemeral loopback port; naming the cookie
  // after the port made it a new name — and a lost browser session — on every
  // launch. The install name keeps one name per app and the per-app separation
  // the port used to provide (Stable, Beta and Canary all serve 127.0.0.1).
  it("names the desktop cookie after the install, not the ephemeral port", () => {
    expect(resolveSessionCookieName({ mode: "desktop", port: 3773, installName: "synara" })).toBe(
      "synara_session_synara",
    );
    expect(resolveSessionCookieName({ mode: "desktop", port: 51911, installName: "synara" })).toBe(
      "synara_session_synara",
    );
    expect(resolveSessionCookieName({ mode: "desktop", port: 3773, installName: "beta" })).toBe(
      "synara_session_beta",
    );
  });

  it("falls back to the port when a desktop server was started outside the shell", () => {
    expect(resolveSessionCookieName({ mode: "desktop", port: 3773 })).toBe("synara_session_3773");
    expect(resolveSessionCookieName({ mode: "desktop", port: 3773, installName: null })).toBe(
      "synara_session_3773",
    );
  });

  it("recognizes only port-scoped desktop cookie names as legacy candidates", () => {
    for (const name of ["synara_session_3773", "synara_session_51423"])
      expect(isLegacyDesktopSessionCookieName(name)).toBe(true);
    for (const name of [
      "synara_session",
      "synara_session_beta",
      "synara_session_canary",
      "synara_session_dev",
      "synara_sessionx",
      "theme",
    ])
      expect(isLegacyDesktopSessionCookieName(name)).toBe(false);
  });

  it("round-trips base64url text", () => {
    const encoded = base64UrlEncode("hello auth");
    expect(encoded).not.toContain("+");
    expect(base64UrlDecodeUtf8(encoded)).toBe("hello auth");
  });

  it("compares signed payloads safely", () => {
    const secret = new Uint8Array([1, 2, 3, 4]);
    const signature = signPayload("payload", secret);

    expect(timingSafeEqualBase64Url(signature, signature)).toBe(true);
    expect(timingSafeEqualBase64Url(signature, signPayload("other", secret))).toBe(false);
  });

  it("derives basic client metadata", () => {
    expect(
      deriveAuthClientMetadata({
        headers: {
          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit Chrome/123",
        },
        remoteAddress: "::ffff:127.0.0.1",
        label: "Local browser",
      }),
    ).toEqual({
      label: "Local browser",
      ipAddress: "127.0.0.1",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit Chrome/123",
      deviceType: "desktop",
      os: "macOS",
      browser: "Chrome",
    });
  });
});
