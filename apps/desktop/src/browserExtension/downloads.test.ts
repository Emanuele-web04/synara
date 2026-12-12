// FILE: browserExtension/downloads.test.ts
// Purpose: Where an agent's downloads may land. The directory is the one place this
//          adapter writes to disk, so it gets the same proof an attach path gets:
//          the real workspace, a real directory, and containment — or no directory.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { downloadDirectory } from "./downloads.ts";

const directories: string[] = [];

function temporary(prefix: string): string {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function workspace(): { root: string; outside: string } {
  const base = temporary("synara-downloads-");
  const root = Path.join(base, "workspace");
  const outside = Path.join(base, "elsewhere");
  FS.mkdirSync(root, { recursive: true });
  FS.mkdirSync(outside, { recursive: true });
  return { root, outside };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

describe("downloadDirectory", () => {
  it("creates and returns the real downloads directory inside the workspace", async () => {
    const { root } = workspace();
    const directory = await downloadDirectory(root);
    expect(directory).toBe(Path.join(FS.realpathSync(root), "downloads"));
    expect(FS.statSync(directory!).isDirectory()).toBe(true);
  });

  it("refuses a downloads entry that links outside the workspace", async () => {
    const { root, outside } = workspace();
    FS.symlinkSync(outside, Path.join(root, "downloads"));
    // The link resolves, and recursive mkdir would follow it: the only honest
    // answer is no directory at all.
    await expect(downloadDirectory(root)).resolves.toBeNull();
    expect(FS.readdirSync(outside)).toEqual([]);
  });

  it("returns null when the workspace root does not resolve", async () => {
    const { root } = workspace();
    await expect(downloadDirectory(Path.join(root, "missing"))).resolves.toBeNull();
  });

  it("returns null for a root that is not an absolute path", async () => {
    const { root } = workspace();
    await expect(downloadDirectory("relative/workspace")).resolves.toBeNull();
    await expect(downloadDirectory(undefined)).resolves.toBeNull();
    expect(root).toBeTruthy();
  });
});
