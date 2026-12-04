// FILE: antigravityCli.test.ts
// Purpose: Background agy commands run as real processes and never reach the user's browser.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import { runAntigravityHelperProcess } from "./antigravityCli";

const SIGN_IN_PROMPT = "Authentication required. Please visit the URL to log in";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")(
  "keeps a signed-out agy from opening the sign-in page in the browser",
  async () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-agy-helper-")));
    roots.push(root);
    const opened = path.join(root, "opened");
    // The browser opener the user has on PATH.
    const userOpeners = path.join(root, "user openers");
    mkdirSync(userOpeners);
    writeFileSync(path.join(userOpeners, "open"), `#!/bin/sh\ntouch '${opened}'\n`, {
      mode: 0o755,
    });
    // A signed-out agy opens Google's page from PATH, prints the link, then waits for a code.
    const agy = path.join(root, "agy");
    writeFileSync(
      agy,
      `#!${process.execPath}
const { status } = require('node:child_process').spawnSync('open', ['https://accounts.google.com/o/oauth2/auth']);
process.stderr.write(${JSON.stringify(`${SIGN_IN_PROMPT}:\n`)} + 'https://accounts.google.com/o/oauth2/auth (open exited ' + status + ')\\n');
setInterval(() => {}, 1000);
`,
      { mode: 0o755 },
    );

    const result = await runAntigravityHelperProcess(agy, ["--print", "/usage"], {
      cwd: root,
      baseEnvironment: {
        HOME: root,
        PATH: `${userOpeners}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      },
      timeoutMs: 10_000,
      stopOnStderr: SIGN_IN_PROMPT,
    });

    expect(result.stderr).toContain(SIGN_IN_PROMPT);
    // The opener agy reached reported success, so agy has no reason to try another way.
    expect(result.stderr).toContain("(open exited 0)");
    expect(existsSync(opened)).toBe(false);
  },
);
