import { describe, expect, it, vi } from "vitest";

import { installedAppIcons } from "./installedAppIcons";

describe("installedAppIcons", () => {
  it("gives the icons of the apps that are here, and asks only for real identifiers", async () => {
    const run = vi.fn(async (file: string) =>
      file.endsWith("mdfind")
        ? "/Applications/Vault.app\n/Applications/Broken.app\n/Users/me/notes.txt\n"
        : "com.example.vault\0com.example.broken",
    );
    const readIcon = vi.fn(async (path: string) => {
      if (path.includes("Broken")) throw new Error("no thumbnail");
      return `data:${path}`;
    });

    const icons = await installedAppIcons(
      ["com.example.vault", "com.example.broken", "com.example.absent", '" || true', 7],
      { run, readIcon },
    );

    expect(icons).toEqual({ "com.example.vault": "data:/Applications/Vault.app" });
    expect(run).toHaveBeenNthCalledWith(1, "/usr/bin/mdfind", [
      'kMDItemCFBundleIdentifier == "com.example.vault" || kMDItemCFBundleIdentifier == "com.example.broken" || kMDItemCFBundleIdentifier == "com.example.absent"',
    ]);
  });

  it("finds none when Spotlight does not answer", async () => {
    const run = vi.fn(async () => Promise.reject(new Error("disabled")));
    const readIcon = vi.fn(async () => "data:icon");

    expect(await installedAppIcons(["com.example.vault"], { run, readIcon })).toEqual({});
    expect(await installedAppIcons("com.example.vault", { run, readIcon })).toEqual({});
  });
});
