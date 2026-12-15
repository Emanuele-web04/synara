// FILE: browserExtension/uploads.test.ts
// Purpose: The attach grant: a model-supplied path is a request that has to survive
//          resolution against the thread's workspace, and anything that leaves it
//          is refused rather than resolved to somewhere else.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveGrantedUploads } from "./uploads.ts";

const directories: string[] = [];

function workspace(): { root: string; outside: string } {
  const base = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-upload-"));
  directories.push(base);
  const root = Path.join(base, "workspace");
  const outside = Path.join(base, "elsewhere");
  FS.mkdirSync(Path.join(root, "docs"), { recursive: true });
  FS.mkdirSync(outside, { recursive: true });
  FS.writeFileSync(Path.join(root, "notes.txt"), "hello");
  FS.writeFileSync(Path.join(root, "docs", "brief.md"), "# brief");
  FS.writeFileSync(Path.join(outside, "secret.txt"), "secret");
  return { root, outside };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

describe("resolveGrantedUploads", () => {
  it("accepts workspace files, relative or absolute", async () => {
    const { root } = workspace();
    const files = await resolveGrantedUploads(root, [
      "notes.txt",
      Path.join(root, "docs/brief.md"),
    ]);
    expect(files.map((file) => file.name)).toEqual(["notes.txt", "docs/brief.md"]);
    expect(files.map((file) => file.bytes)).toEqual([5, 7]);
  });

  it("accepts a filename starting with two dots and counts repeated attachments once", async () => {
    const { root } = workspace();
    FS.writeFileSync(Path.join(root, "..draft.txt"), "ok");
    expect(await resolveGrantedUploads(root, ["..draft.txt", "..draft.txt"])).toMatchObject([
      { name: "..draft.txt", bytes: 2 },
    ]);
  });

  it("refuses a path outside the workspace", async () => {
    const { root, outside } = workspace();
    await expect(resolveGrantedUploads(root, [Path.join(outside, "secret.txt")])).rejects.toThrow(
      /outside this thread's workspace/,
    );
    await expect(resolveGrantedUploads(root, ["../elsewhere/secret.txt"])).rejects.toThrow(
      /outside this thread's workspace/,
    );
  });

  it("refuses a symlink that leaves the workspace", async () => {
    const { root, outside } = workspace();
    FS.symlinkSync(Path.join(outside, "secret.txt"), Path.join(root, "link.txt"));
    await expect(resolveGrantedUploads(root, ["link.txt"])).rejects.toThrow(
      /outside this thread's workspace/,
    );
  });

  it("refuses a directory, a missing file and an empty list", async () => {
    const { root } = workspace();
    await expect(resolveGrantedUploads(root, ["docs"])).rejects.toThrow(/not a regular file/);
    await expect(resolveGrantedUploads(root, ["missing.txt"])).rejects.toThrow(
      /not in this thread's workspace/,
    );
    await expect(resolveGrantedUploads(root, [])).rejects.toThrow(/at least one file/);
  });

  it("refuses when the call carries no workspace", async () => {
    const { root } = workspace();
    await expect(resolveGrantedUploads(undefined, ["notes.txt"])).rejects.toThrow(
      /no workspace to attach from/,
    );
    await expect(resolveGrantedUploads("relative/root", ["notes.txt"])).rejects.toThrow(
      /no workspace to attach from/,
    );
    expect(root).toBeTruthy();
  });

  it("keeps the first of a repeated path", async () => {
    const { root } = workspace();
    const files = await resolveGrantedUploads(root, ["notes.txt", "./notes.txt"]);
    expect(files).toHaveLength(1);
  });
});
