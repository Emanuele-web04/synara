import { describe, expect, it } from "vitest";

import { blockedSearchMessage, isExaUrl } from "./searchFilter.ts";

const search = (query: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "web_search_exa", arguments: { query } },
});
const fake = (...parts: string[]) => parts.join("");

describe("blockedSearchMessage", () => {
  it.each([
    ["password, key or token", `why is ${fake("sk-", "ant-api03-abcDEF123456ghiJKL")} rejected`],
    ["password, key or token", `401 with ${fake("gh", "p_abcdefghijklmnopqrstuv123456")}`],
    ["password, key or token", fake("sk_", "live_abcdefghijklmnop1234")],
    ["password, key or token", "postgres login password=correcthorse"],
    ["password, key or token", "my password is hunter42x"],
    ["password, key or token", "postgres://admin:s3cret@db.internal/app"],
    ["password, key or token", "https://files.example.com/a?token=abc123def456"],
    ["password, key or token", "https://files.example.com/a?token%3Dabc123def456"],
    ["password, key or token", fake("-----BEGIN ", "PRIVATE KEY-----\nabc")],
    ["password, key or token", "decode wJalrXUtnFEMIK7MDEN9bPxRfiCYEXAMPLEKEY"],
    ["email address", "who is mario.rossi@example.it"],
    ["phone number", "who owns +39 333 123 4567"],
    ["payment card", "charge 4242 4242 4242 4242 failed"],
    ["payment card", "bank for IT60 X054 2811 1010 0000 0123 456"],
    ["account name", "ENOENT /Users/mrossi/acme/src/index.ts"],
    ["account name", String.raw`cannot open C:\Users\mrossi\acme\app.ts`],
    ["block of code", "fix\nconst a = load();\nif (a) {\n  save(a);\n}"],
    ["block of code", "what is wrong\n```ts\nsave(user)\n```"],
  ])("blocks %s", (label, query) => {
    expect(blockedSearchMessage(search(query))).toContain(label);
  });

  it.each([
    "bun 1.5 release notes",
    "SyntaxError: Unexpected token: identifier in JSON",
    "how to rotate an API key in Stripe",
    "react password input type=password autocomplete",
    "docker POSTGRES_PASSWORD=<password> env",
    "what is 169.254.169.254",
    "npm install react@18.3.0-canary.abc and @types/node@22.1.0",
    "retina icon@2x.png",
    "git clone git@github.com:oven-sh/bun.git",
    "https://github.com/oven-sh/bun/commit/be4be23c5bb9ef4fc76a47c6b9d4522becf32d15",
    "https://example.com/blog/sk-hynix-2026-memory-prices-and-what-they-mean-for-you",
    "https://example.com/posts/550e8400-e29b-41d4-a716-446655440000",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "events between 2026-12-24T10:00:00+01:00 and 2026-12-31",
    "order 4242 4242 4242 4241",
    "permission denied /home/node/app/index.js",
    "Cannot read properties of undefined (reading 'map')",
    "useEffect(() => {}, []) runs twice",
  ])("sends %s", (query) => {
    expect(blockedSearchMessage(search(query))).toBeNull();
  });

  it("checks every argument and every call without repeating what it found", () => {
    const fetch = {
      method: "tools/call",
      params: {
        name: "web_fetch_exa",
        arguments: { urls: ["https://a.com", "https://b.com/?u=a@b.com"] },
      },
    };
    const message = blockedSearchMessage([search("bun"), fetch]);
    expect(message).toContain("email address");
    expect(message).not.toContain("a@b.com");
  });

  it("refuses text too long to check, and checks the longest text quickly", () => {
    expect(blockedSearchMessage(search("a ".repeat(10_001)))).toContain("too long");
    for (const unit of ["token=", "a@", "+1 ", "```\n ", "; ", "AB12 ", "x://a:", "bearer "]) {
      const started = performance.now();
      blockedSearchMessage(search(unit.repeat(Math.floor(20_000 / unit.length))));
      expect(performance.now() - started).toBeLessThan(1_000);
    }
  });

  it("ignores requests that are not tool calls", () => {
    expect(
      blockedSearchMessage({ method: "initialize", params: { contact: "a@b.com" } }),
    ).toBeNull();
    expect(blockedSearchMessage(undefined)).toBeNull();
  });
});

it("recognizes only Exa's servers", () => {
  expect(isExaUrl("https://mcp.exa.ai/mcp?login")).toBe(true);
  expect(isExaUrl("https://mcp.eu.exa.ai/mcp")).toBe(true);
  expect(isExaUrl("https://notexa.ai/mcp")).toBe(false);
});
