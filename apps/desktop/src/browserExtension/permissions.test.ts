import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, afterEach, beforeEach } from "vitest";
import { BrowserPermissions, type PermissionPrompt } from "./permissions.ts";
import { TabRecovery } from "./recovery.ts";
import { installExtension } from "./install.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "synara-consent-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});
const request = {
  profileId: "a",
  profile: "Work",
  token: "first",
  origin: "https://example.test",
  capability: "scripts" as const,
  verify: async () => {},
};
it("remembers only the chosen origin, pairing and capability, including after relaunch", async () => {
  const path = join(dir, "grants");
  const prompt = vi.fn<PermissionPrompt>().mockResolvedValueOnce("site").mockResolvedValue("deny");
  await new BrowserPermissions(path, prompt).authorize(request);
  const fresh = new BrowserPermissions(path, prompt);
  await fresh.authorize(request);
  expect(prompt).toHaveBeenCalledTimes(1);
  for (const change of [
    { origin: "https://sub.example.test" },
    { origin: "https://example.test:8000" },
    { origin: "http://example.test" },
    { token: "next" },
    { profileId: "b" },
    { capability: "console" as const },
  ])
    await expect(fresh.authorize({ ...request, ...change })).rejects.toThrow("denied");
  expect(readFileSync(path, "utf8")).not.toMatch(/example|first/);
  fresh.clear("a");
  await expect(new BrowserPermissions(path, prompt).authorize(request)).rejects.toThrow("denied");
});
it("distinguishes temporary and profile decisions and aborts active grants on reset", async () => {
  const prompt = vi
    .fn<PermissionPrompt>()
    .mockResolvedValueOnce("once")
    .mockResolvedValueOnce("profile")
    .mockResolvedValue("deny");
  const permissions = new BrowserPermissions(join(dir, "grants"), prompt);
  await permissions.authorize(request);
  expect(permissions.count).toBe(0);
  await permissions.authorize(request);
  const active = await permissions.authorize({ ...request, origin: "https://elsewhere.test" });
  expect(prompt).toHaveBeenCalledTimes(2);
  await expect(permissions.authorize({ ...request, capability: "pdf" })).rejects.toThrow("denied");
  permissions.clear();
  expect(active.aborted).toBe(true);
});
it("discards a late answer after reset or navigation", async () => {
  const permissions = new BrowserPermissions(join(dir, "grants"), async () => "profile");
  const pending = permissions.authorize(request);
  permissions.clear();
  await expect(pending).rejects.toThrow();
  await expect(
    permissions.authorize({
      ...request,
      verify: async () => {
        throw new Error("moved");
      },
    }),
  ).rejects.toThrow("moved");
  expect(permissions.count).toBe(0);
});
it("binds recovery tickets to both the original pairing and browser-local tab", () => {
  const recovery = new TabRecovery(join(dir, "key"));
  const grant = { threadId: "thread-a", id: "inbox", group: "test", openedAt: Date.now() };
  const ticket = recovery.issue("a", 8, grant);
  expect(recovery.recover("a", 8, ticket)).toEqual(grant);
  expect(recovery.recover("b", 8, ticket)).toBeUndefined();
  expect(recovery.recover("a", 9, ticket)).toBeUndefined();
  expect(
    recovery.recover("a", 8, (ticket[0] === "A" ? "B" : "A") + ticket.slice(1)),
  ).toBeUndefined();
  expect(
    recovery.recover("a", 8, recovery.issue("a", 8, { ...grant, openedAt: 0 })),
  ).toBeUndefined();
});
it("refreshes an installed bundle without copying private files", async () => {
  const files = ["NOTICE", "background.js", "options.html", "options.js", "manifest.json"];
  for (const file of [...files, "pairing.json"]) writeFileSync(join(dir, file), "before");
  await installExtension(dir, dir, true);
  expect(readdirSync(dir)).not.toContain("unpacked");
  const folder = await installExtension(dir, dir);
  writeFileSync(join(dir, "background.js"), "after");
  expect(await installExtension(dir, dir, true)).toBe(folder);
  expect(readdirSync(folder).toSorted()).toEqual(files.toSorted());
  expect(readFileSync(join(folder, "background.js"), "utf8")).toBe("after");
});
