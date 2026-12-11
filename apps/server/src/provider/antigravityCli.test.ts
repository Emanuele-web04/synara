// FILE: antigravityCli.test.ts
// Purpose: Background agy commands run as real processes, never reach the user's browser, and
//          keep an additional account on its own sign-in file.

import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import { runAntigravityHelperProcess, withAntigravityFileTokenStore } from "./antigravityCli";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")(
  "has a signed-out agy report the missing sign-in instead of opening the browser",
  async () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-agy-helper-")));
    roots.push(root);
    const opened = path.join(root, "opened");
    // The browser opener the user has on PATH.
    writeFileSync(path.join(root, "open"), `#!/bin/sh\ntouch '${opened}'\n`, { mode: 0o755 });
    // Like a signed-out agy 1.5: stdin on a terminal or /dev/null starts Google's sign-in in the
    // browser and waits for it; any other stdin fails at once.
    const agy = path.join(root, "agy");
    writeFileSync(
      agy,
      `#!${process.execPath}
if (require('node:fs').fstatSync(0).isCharacterDevice()) {
  require('node:child_process').spawnSync('open', ['https://accounts.google.com/o/oauth2/auth']);
  setInterval(() => {}, 1000);
} else {
  process.stderr.write("Error: authentication required. Run 'agy' to log in, then retry.\\n");
  process.exit(1);
}
`,
      { mode: 0o755 },
    );

    const result = await runAntigravityHelperProcess(agy, ["--print", "/usage"], {
      cwd: root,
      baseEnvironment: {
        HOME: root,
        PATH: `${root}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      },
      timeoutMs: 10_000,
    });

    expect(result).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("authentication required"),
    });
    expect(existsSync(opened)).toBe(false);
  },
);

it.skipIf(process.platform === "win32").each([
  ["an account on agy's file store", { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" }, true],
  ["the default account", {}, false],
])("runs agy as if over SSH only for %s", async (_name, account, ssh) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-agy-helper-")));
  roots.push(root);
  const agy = path.join(root, "agy");
  writeFileSync(
    agy,
    `#!${process.execPath}\nprocess.stdout.write(process.env.SSH_CONNECTION ?? "");\n`,
    { mode: 0o755 },
  );

  const result = await runAntigravityHelperProcess(agy, ["usage", "--json"], {
    cwd: root,
    baseEnvironment: { HOME: root, PATH: path.dirname(process.execPath), ...account },
    timeoutMs: 10_000,
  });

  expect(result.code).toBe(0);
  expect(result.stdout !== "").toBe(ssh);
});

it("keeps a real SSH session and leaves Windows and the keychain account alone", () => {
  const fileStore = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
  expect(withAntigravityFileTokenStore(fileStore, "linux").SSH_CONNECTION).toBeTruthy();
  expect(
    withAntigravityFileTokenStore(
      { ...fileStore, SSH_CONNECTION: "10.0.0.2 5 10.0.0.1 22" },
      "darwin",
    ),
  ).toEqual({
    ...fileStore,
    SSH_CONNECTION: "10.0.0.2 5 10.0.0.1 22",
  });
  expect(withAntigravityFileTokenStore(fileStore, "win32")).toEqual(fileStore);
  expect(
    withAntigravityFileTokenStore({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "false" }, "darwin"),
  ).toEqual({
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "false",
  });
});
