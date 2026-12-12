import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

import { launchBrowser } from "./browser";

// Exercise the actual hash router. Only the dashboard API is simulated.
it("keeps a failed status change scoped to its original issue", async () => {
  await using resources = new AsyncDisposableStack();
  const dist = await mkdtemp(path.join(tmpdir(), "synara-analytics-"));
  resources.defer(() => rm(dist, { recursive: true, force: true }));
  await promisify(execFile)("bun", ["run", "build", "--outDir", dist], {
    cwd: path.resolve(import.meta.dirname, "../../../analytics"),
  });
  const browser = await launchBrowser();
  resources.defer(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const failure = Promise.withResolvers<void>();
  const nextIssue = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route("**/*", async (route) => {
    const { pathname } = new URL(route.request().url());
    switch (pathname) {
      case "/":
        return route.fulfill({ path: path.join(dist, "index.html") });
      case "/api/session":
        return route.fulfill({ json: { authenticated: true } });
      case "/api/filters":
        return route.fulfill({ json: { versions: [], platforms: [] } });
      case "/api/status":
        return route.fulfill({ json: { lastEventAt: null } });
      case "/api/issues/a/status":
        if (++attempts === 2) await failure.promise;
        return route.fulfill({ status: 500, json: { error: "fixture" } });
      case "/api/issues/a":
      case "/api/issues/b": {
        const key = pathname.slice(-1);
        if (key === "b") await nextIssue.promise;
        const issue = {
          key,
          title: "Issue " + key,
          status: key === "a" ? "open" : "resolved",
          firstSeen: "2026-01-01",
          lastSeen: "2026-01-02",
          users: 1,
          events: 1,
        };
        return route.fulfill({
          json: { issue, timeseries: [1], occurrences: [], byVersion: [], byPlatform: [] },
        });
      }
      default:
        return pathname.startsWith("/assets/")
          ? route.fulfill({ path: path.join(dist, "assets", path.basename(pathname)) })
          : route.abort();
    }
  });

  await page.goto("https://dashboard.invalid/#/issues/a");
  const actions = page.locator(".detail-actions button");
  const resolve = page.getByRole("button", { name: "Resolve", exact: true });
  const failed = () => page.waitForResponse((response) => response.url().endsWith("/a/status"));
  const first = failed();
  await resolve.click();
  await first;
  await resolve.waitFor();
  expect(await actions.allTextContents()).toEqual(["Resolve", "Ignore"]);

  const second = failed();
  await resolve.click();
  const reopen = page.getByRole("button", { name: "Reopen", exact: true });
  await reopen.waitFor();
  const loading = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/issues/b",
  );
  await page.evaluate("location.hash = '#/issues/b'");
  await loading;
  expect(await actions.count()).toBe(0);
  expect(await page.locator(".skeleton-h1").isVisible()).toBe(true);
  nextIssue.resolve();
  await page.getByRole("heading", { name: "Issue b", exact: true }).waitFor();
  expect(await reopen.isEnabled()).toBe(true);
  failure.resolve();
  await second;
  await page.evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  expect(await actions.allTextContents()).toEqual(["Reopen"]);
});
