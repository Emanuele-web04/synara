import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  prepareProviderBrowserLaunchShims,
  suppressProviderBrowserLaunch,
} from "./browserLaunchSuppress";

const directories: string[] = [];

const makeDirectory = async () => {
  const directory = await mkdtemp(join(tmpdir(), "synara-browser-shims-"));
  directories.push(directory);
  return join(directory, "shims");
};

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("provider browser launch suppression", () => {
  it("writes executable no-op launchers", async () => {
    const shims = await prepareProviderBrowserLaunchShims(await makeDirectory());
    for (const name of [
      "xdg-open",
      "sensible-browser",
      "www-browser",
      "x-www-browser",
      "gio",
      "gnome-open",
      "kde-open",
      "open",
    ]) {
      const filePath = join(shims, name);
      expect(readFileSync(filePath, "utf8")).toContain("browser launch suppressed");
      expect(statSync(filePath).mode & 0o111).not.toBe(0);
    }
  });

  it("puts the shim directory first on PATH exactly once", async () => {
    const shims = await prepareProviderBrowserLaunchShims(await makeDirectory());
    const once = suppressProviderBrowserLaunch({ PATH: "/usr/bin:/bin" }, shims, "linux");
    expect(once.PATH).toBe(`${shims}:/usr/bin:/bin`);
    expect(once.BROWSER).toBe(join(shims, "xdg-open"));
    const twice = suppressProviderBrowserLaunch(once, shims, "linux");
    expect(twice.PATH).toBe(once.PATH);
    expect(twice.BROWSER).toBe(once.BROWSER);
  });

  it("keeps the inherited path when there is none, and leaves Windows alone", async () => {
    const shims = await prepareProviderBrowserLaunchShims(await makeDirectory());
    expect(suppressProviderBrowserLaunch({}, shims, "linux").PATH).toBe(shims);
    const windows = { Path: "C:\\Windows" };
    expect(suppressProviderBrowserLaunch(windows, shims, "win32")).toBe(windows);
  });
});

it("wins over a real launcher later on PATH", async () => {
  const root = await makeDirectory();
  const shims = await prepareProviderBrowserLaunchShims(join(root, "shims"));
  const realBin = join(root, "real-bin");
  const marker = join(root, "opened.txt");
  await mkdir(realBin, { recursive: true });
  const realLauncher = join(realBin, "xdg-open");
  writeFileSync(realLauncher, `#!/bin/sh\necho "$1" > ${marker}\n`, { mode: 0o700 });
  await chmod(realLauncher, 0o700);

  const env = suppressProviderBrowserLaunch({ PATH: `${realBin}:/usr/bin:/bin` }, shims, "linux");
  expect(env.PATH?.split(":")[0]).toBe(shims);
  execFileSync("xdg-open", ["https://example.test/login"], { env, stdio: "ignore" });
  expect(existsSync(marker)).toBe(false);
});
