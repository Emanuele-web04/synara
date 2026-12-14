// FILE: diagnosticsRedaction.test.ts
// Purpose: Table-driven coverage of every diagnostics redaction rule.

import { describe, expect, it } from "vitest";

import {
  classifyDesktopUpdateFailure,
  redactDiagnosticText,
  sanitizeDesktopUpdateFailureReason,
} from "./diagnosticsRedaction";

describe("updater failure reasons", () => {
  it.each([
    ["Timed out while checking for updates. Try again.", "timeout"],
    ["Request timed out after 15000ms of inactivity.", "timeout"],
    ["The update couldn’t be installed automatically.", "timeout"],
    ["Download stalled after 60 seconds without progress. Try again.", "timeout"],
    ["net::ERR_CONNECTION_TIMED_OUT", "timeout"],
    [
      "Update download stalled and could not resume (idle-timeout; 10/100 bytes after 7 attempts).",
      "timeout",
    ],
    [
      "Update download stalled and could not resume (request-error: net::ERR_INTERNET_DISCONNECTED; 0/? bytes after 7 attempts).",
      "network",
    ],
    [
      "Update download stalled and could not resume (request-error: net::ERR_CONNECTION_TIMED_OUT; 10/100 bytes after 7 attempts).",
      "timeout",
    ],
    [
      "Update download stalled and could not resume (request-error: net::ERR_ABORTED; 0/? bytes after 7 attempts).",
      "cancelled",
    ],
    [
      "Update download stalled and could not resume (request-abort; 0/? bytes after 7 attempts).",
      "network",
    ],
    [
      "Update download stalled and could not resume (response-error; 0/? bytes after 7 attempts).",
      "network",
    ],
    [
      "Update download stalled and could not resume (response-aborted; 10/100 bytes after 7 attempts).",
      "network",
    ],
    [
      "Update download stalled and could not resume (premature-end; 10/100 bytes after 7 attempts).",
      "network",
    ],
    [
      "Update download stalled and could not resume (http-429; 0/? bytes after 7 attempts).",
      "http-client",
    ],
    [
      "Update download stalled and could not resume (http-503; 0/? bytes after 7 attempts).",
      "http-server",
    ],
    ["net::ERR_INTERNET_DISCONNECTED", "network"],
    ["net::ERR_CERT_AUTHORITY_INVALID", "network"],
    ['403 Forbidden\n"private request detail"\nHeaders: {}', "http-client"],
    ["502 Bad Gateway\nHeaders: {}", "http-server"],
    // Captured from the installed runtime's createHttpError with an object description.
    ['403 Forbidden\n{\n  "message": "synthetic object detail"\n}\nHeaders: {}', "http-client"],
    [
      '503 Service Unavailable\n{\n  "message": "synthetic object detail"\n}\nHeaders: {}',
      "http-server",
    ],
    ["Cannot download update: HTTP 403.", "http-client"],
    [
      "Cannot find remote-mac.yml in the latest release artifacts (https://private/feed)",
      "manifest",
    ],
    [
      "Cannot parse update info from remote.yml in the latest release artifacts (private)",
      "manifest",
    ],
    [
      "Cannot find remote-linux-arm64.yml in the latest release artifacts (https://private/feed)",
      "manifest",
    ],
    [
      "Cannot parse update info from remote-linux-arm64.yml in the latest release artifacts (private)",
      "manifest",
    ],
    ["No published versions on GitHub", "release-feed"],
    ["Cannot parse releases feed: private XML", "release-feed"],
    ["sha512 checksum mismatch (expected private, got private).", "verification"],
    ["The downloaded update could not be verified: private path", "verification"],
    ["Update download size mismatch (1024 != 2048 bytes).", "verification"],
    ["The downloaded update could not be reverified. Download it again.", "verification"],
    [
      "The downloaded update changed during install preparation. Download it again.",
      "verification",
    ],
    [
      "New version 1.0.6-remote.40 is not signed by the application owner: synthetic signature detail",
      "verification",
    ],
    ["cancelled", "cancelled"],
    ["net::ERR_ABORTED", "cancelled"],
  ])("classifies known updater message %s without returning its contents", (message, reason) => {
    expect(classifyDesktopUpdateFailure(message)).toBe(reason);
    expect(sanitizeDesktopUpdateFailureReason(reason)).toBe(reason);
  });

  it.each([
    undefined,
    null,
    "",
    "customer requested a timeout at /private/project",
    "customer text: net::ERR_INTERNET_DISCONNECTED",
    "502 customer note without an HTTP error envelope",
    "net::ERR_CUSTOMER_SECRET",
    "Update download size mismatch (private != data bytes).",
    "The downloaded update could not be reverified for customer-secret",
    "Cannot find remote-linux-private.yml in the latest release artifacts (private)",
    "Update download stalled and could not resume (http-customer-secret; 0/? bytes after 7 attempts).",
    "Update download stalled and could not resume (request-abort: customer-secret; 0/? bytes after 7 attempts).",
    "New version customer-secret is not signed by the application owner: private",
    "The downloaded update changed during private customer preparation.",
    "Update download stalled and could not resume (request-error: net::ERR_CUSTOMER_SECRET; 0/? bytes after 7 attempts).",
    "Update download stalled and could not resume (request-error: customer text net::ERR_INTERNET_DISCONNECTED; 0/? bytes after 7 attempts).",
    "Update download stalled and could not resume (request-error: net::ERR_INTERNET_DISCONNECTED; private/total bytes after 7 attempts).",
    "network",
  ])("keeps unrecognized input %s unknown", (message) => {
    expect(classifyDesktopUpdateFailure(message)).toBe("unknown");
  });

  it("rejects arbitrary category text", () => {
    expect(sanitizeDesktopUpdateFailureReason("customer-secret")).toBeUndefined();
    expect(sanitizeDesktopUpdateFailureReason({ reason: "timeout" })).toBeUndefined();
    expect(sanitizeDesktopUpdateFailureReason("unknown")).toBe("unknown");
  });
});

const OPTS = { homeDir: "/Users/kartik", maxLength: 16 * 1024 };
const redact = (text: string) => redactDiagnosticText(text, OPTS);

describe("redactDiagnosticText", () => {
  it.each([
    [
      "home directory collapses to ~ then basename",
      "crash at /Users/kartik/.synara-beta/logs/x.log",
      "~/…/x.log",
      "/Users/kartik",
    ],
    ["macOS user path", "open /Users/alice/project failed", "~/…/project", "alice"],
    ["linux user path", "open /home/bob/project failed", "~/…/project", "bob"],
    ["windows user path", "open C:\\Users\\carol\\file.txt failed", "~/…/file.txt", "carol"],
    [
      "windows user path with spaces",
      "open C:\\Users\\John Doe\\docs\\file.txt failed",
      "~/…/file.txt",
      "Doe",
    ],
    [
      "path collapses to basename, folders dropped",
      "crash in /Users/kartik/code/secret-repo/main.ts",
      "~/…/main.ts",
      "secret-repo",
    ],
    [
      "Windows directory names with spaces are dropped",
      "open C:\\Users\\John Doe\\Private Project\\work tree\\main.ts:12:3 failed",
      "~/…/main.ts:12:3",
      "Private Project",
    ],
    [
      "POSIX directory names with spaces are dropped",
      "at load (/Users/kartik/Private Project/work tree/main.ts:12:3)",
      "~/…/main.ts:12:3",
      "work tree",
    ],
    ["email", "contact user@example.com for help", "<email>", "user@example.com"],
    [
      "URL query and fragment dropped",
      "GET https://api.example.com/v1/items?key=secret&id=1#frag failed",
      "https://api.example.com/…",
      "secret",
    ],
    [
      "URL userinfo redacted",
      "GET https://user:password@example.com/x failed",
      "https://<redacted>@example.com/…",
      "password",
    ],
    [
      "non-http URL userinfo redacted",
      "connect postgres://admin:s3cret@db.internal:5432/app?ssl=true",
      "postgres://<redacted>@db.internal:5432/…",
      "s3cret",
    ],
    [
      "loopback IPv4 URL keeps a recognizable local host and port",
      "fetch http://127.0.0.1:43123/api failed",
      "http://localhost:43123/…",
      "127.0.0.1",
    ],
    [
      "loopback IPv6 WebSocket URL keeps a recognizable local host and port",
      "connect ws://[::1]:43123/api failed",
      "ws://localhost:43123/…",
      "::1",
    ],
    [
      "external IP URL remains redacted with its port",
      "connect wss://192.168.1.20:43123/api failed",
      "wss://<ip>:43123/…",
      "192.168.1.20",
    ],
    [
      "https git remote keeps only the host",
      "clone https://github.com/acme/private-repo.git failed",
      "https://github.com/…",
      "private-repo",
    ],
    [
      "ticket URL path dropped",
      "see https://jira.acme.internal/browse/SECRET-42",
      "https://jira.acme.internal/…",
      "SECRET-42",
    ],
    [
      "standard base64 secret",
      "aws_secret wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY1 used",
      "[redacted]",
      "wJalrXUtnFEMI",
    ],
    ["scp-style git url", "clone git@github.com:org/repo.git done", "<git-url>", "org/repo"],
    ["ssh git url", "clone ssh://git@gitlab.com/org/repo done", "<git-url>", "org/repo"],
    ["Bearer token", "sent Bearer abc.def.ghi upstream", "Bearer [redacted]", "abc.def.ghi"],
    [
      "Authorization header",
      "header Authorization: Basic dXNlcjpwYXNz sent",
      "Authorization: [redacted]",
      "dXNlcjpwYXNz",
    ],
    ["OpenAI key", "key sk-AbCdEfGhIjKlMnOpQrStUvWx used", "[redacted]", "sk-AbCd"],
    ["Anthropic key", "key sk-ant-api03-XYZ_123 used", "[redacted]", "sk-ant-"],
    ["GitHub PAT", "token ghp_0123456789abcdefABCDEF1234 ok", "[redacted]", "ghp_0123"],
    [
      "GitHub fine-grained PAT",
      "token github_pat_11ABCDEFG0abcdefghijklmn ok",
      "[redacted]",
      "github_pat_",
    ],
    ["Slack token", "xoxb-1234-5678-abcdef leaked", "[redacted]", "xoxb-"],
    ["AWS access key", "credential AKIAIOSFODNN7EXAMPLE found", "[redacted]", "AKIA"],
    ["Google API key", "key AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe", "[redacted]", "AIza"],
    [
      "JWT",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.signature_here",
      "[redacted]",
      "eyJhbGci",
    ],
    [
      "JSON secret field",
      '{"apiKey": "supersecretvalue", "ok": true}',
      '"[redacted]"',
      "supersecretvalue",
    ],
    [
      "env-style password",
      "DATABASE_PASSWORD=hunter2please loaded",
      "DATABASE_PASSWORD=[redacted]",
      "hunter2please",
    ],
    ["colon-style password", "config password: hunter2 loaded", "password: [redacted]", "hunter2"],
    ["header-style api key", "X-Api-Key: abc123xyz rejected", "X-Api-Key: [redacted]", "abc123xyz"],
    ["base64-ish secret value", "AccountKey=abc/+= stored", "AccountKey=[redacted]", "abc/+"],
    [
      "cookie header redacted whole",
      "req Cookie: a=b; PHPSESSID=deadbeefcafe sent",
      "Cookie: [redacted]",
      "PHPSESSID",
    ],
    [
      "set-cookie header redacted whole",
      "res Set-Cookie: session=abc123; Path=/ ok",
      "Set-Cookie: [redacted]",
      "abc123",
    ],
    [
      "PEM private key block",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7\n-----END RSA PRIVATE KEY-----\ndone",
      "[redacted private key]",
      "MIIE",
    ],
    ["IPv4", "dial 192.168.1.20:8080 refused", "<ip>", "192.168.1.20"],
    ["IPv6", "dial fe80::1ff:fe23:4567:890a refused", "<ip>", "fe80::"],
    ["numeric IPv6", "dial [2001:4860:4860::8888] refused", "<ip>", "2001:4860"],
    [
      "long opaque token",
      "trace 0123456789abcdef0123456789abcdef01234567 done",
      "[redacted]",
      "0123456789abcdef0123456789abcdef",
    ],
  ])("%s", (_name, input, mustContain, mustNotContain) => {
    const out = redact(input);
    expect(out).toContain(mustContain);
    if (mustNotContain) expect(out).not.toContain(mustNotContain);
  });

  it("keeps a normal stack trace readable", () => {
    const input = [
      "Error: request failed with status 500",
      "    at fetchFeed (apps/desktop/src/update.ts:123:45)",
      "    at async checkForUpdates (apps/desktop/src/main.ts:678:9)",
    ].join("\n");
    const out = redact(input);
    expect(out).toContain("at fetchFeed");
    expect(out).toContain("update.ts:123:45");
    expect(out).toContain("status 500");
  });

  it("keeps local-scheme stack frames and relative paths readable", () => {
    const out = redact(
      [
        "at render (synara-beta://app/assets/index-abc123.js:10:5)",
        "at load (file:///Applications/Synara%20Beta.app/Contents/Resources/app.asar/dist/main.js:88:1)",
        "at run (node_modules/effect/dist/internal/fiberRuntime.js:1:2)",
      ].join("\n"),
    );
    expect(out).toContain("synara-beta://app/assets/index-abc123.js:10:5");
    expect(out).toContain("app.asar/dist/main.js:88:1");
    expect(out).toContain("node_modules/effect/dist/internal/fiberRuntime.js");
  });

  it("keeps HH:MM:SS timestamps in log excerpts readable", () => {
    const out = redact("2026-09-23T12:34:56.789Z backend exited");
    expect(out).toContain("12:34:56");
  });

  it.each([
    "net::ERR_CONNECTION_CLOSED",
    "net::ERR_NETWORK_CHANGED",
    "at writeOrBuffer (node:internal/streams/writable:570:12)",
  ])("keeps network codes and Node stack locations readable: %s", (input) => {
    expect(redact(redact(input))).toBe(input);
  });

  it("masks new Authorization credentials and preserves text after masked headers", () => {
    const report = [
      "Authorization: [redacted] Retry was delayed.",
      "Authorization: Basic dXNlcjpwYXNz",
      "Composer lost focus.",
    ].join("\n");
    const expected = [
      "Authorization: [redacted] Retry was delayed.",
      "Authorization: [redacted]",
      "Composer lost focus.",
    ].join("\n");

    expect(redact(report)).toBe(expected);
    expect(redact(redact(report))).toBe(expected);
  });

  it.each([
    "Authorization: [redacted], retry delayed.",
    "Authorization: [redacted]. Retry delayed.",
    "Authorization: [redacted]—retry delayed.",
    "Authorization:\nRetry delayed.",
  ])("keeps punctuation and report text after an empty or masked header: %s", (report) => {
    expect(redact(report)).toBe(report);
  });

  it.each([
    "synthetic-test",
    "Basic synthetic-test",
    "Basic\r\n synthetic-test",
    'Bearer\n\t"synthetic token"',
    "Negotiate \r\n\tsynthetic-test",
    'Digest username="user",\r\n response="synthetic-test"',
    "Bearer synthetic-test",
    "Bearer\u00a0synthetic-test",
    "Bearer",
  ])("masks Authorization credentials without reading the next line: %s", (value) => {
    const report = `Authorization: ${value}\nRetry delayed.`;
    const expected = "Authorization: [redacted]\nRetry delayed.";
    expect(redact(report)).toBe(expected);
    expect(redact(redact(report))).toBe(expected);
  });

  it("masks an Authorization value folded immediately after the colon", () => {
    const report = "Authorization:\r\n Basic synthetic-test\nRetry delayed.";
    expect(redact(redact(report))).toBe("Authorization: [redacted]\nRetry delayed.");
  });

  it("masks a folded Bearer credential outside the Authorization header", () => {
    const report = "Bearer\r\n synthetic-test\nRetry delayed.";
    expect(redact(redact(report))).toBe("Bearer [redacted]\nRetry delayed.");
  });

  it("truncates to maxLength", () => {
    const out = redactDiagnosticText("log line ".repeat(500), { maxLength: 100 });
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.endsWith("…")).toBe(true);
  });

  it("redacts a 64 KiB adversarial string in bounded time", () => {
    // Long alphanumeric runs used to drive the sensitive-key pattern into
    // quadratic backtracking.
    const input = `password: hunter2 ${"a".repeat(64 * 1024)}`;
    // Warm the regex JIT first: a cold first call on a slow CI runner measures
    // compilation, not the linear-vs-quadratic behavior this test guards.
    redact(input);
    const started = performance.now();
    const out = redact(input);
    const elapsed = performance.now() - started;
    // Quadratic backtracking on 64 KiB takes seconds; the linear path takes a
    // few milliseconds. The loose bound keeps shared CI runners from flaking.
    expect(elapsed).toBeLessThan(500);
    expect(out).toContain("password: [redacted]");
    expect(out).not.toContain("hunter2");
  });

  it("redacts a PEM block that spans the maxLength cut", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\n" + "A".repeat(200) + "\n-----END PRIVATE KEY-----\n";
    const out = redactDiagnosticText(`${"x".repeat(50)}${pem}${"y".repeat(200)}`, {
      maxLength: 100,
    });
    expect(out).not.toContain("PRIVATE KEY");
  });

  it("works without homeDir", () => {
    const out = redactDiagnosticText("email me at a@b.co", { maxLength: 1024 });
    expect(out).toContain("<email>");
  });
});

it.each([
  'Authorization: Bearer "left private"',
  "Bearer 'left private'",
  "auth=Token private",
  "password=left;private",
  "password=left&private",
  'password=left,token="right private"',
  "keyMaterial=private",
  "--client-secret private",
  "--refresh-token private",
])("masks complete credentials in %s", (input) => {
  const output = redact(input + "\nRetry failed");
  expect(output).not.toContain("private");
  expect(output).toContain("Retry failed");
  expect(redact(output)).toEqual(output);
});

it("preserves common UI labels in bug reports", () => {
  const report = "Keyboard: Enter failed\nSidebar: Missing after restart";
  expect(redact(report)).toBe(report);
});
