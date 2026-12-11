import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import { RUN_DIR } from "../paths.ts";
import { expect, test } from "./mates.ts";

test("A mate proposal card creates the mate", async ({ mates, screen, app }) => {
  const name = `Docs ${Date.now() % 100000}`;
  mates.script({
    rules: [
      {
        match: "You are SynMate, the main mate.*PROPOSE-1",
        steps: [
          {
            tool: "synara_mate_propose",
            args: { name, role: "Writes and fixes docs", reason: "You asked for docs help." },
          },
          { say: "I proposed a docs mate." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await mates.send("PROPOSE-1 I need a docs mate");
  // Earlier tests leave answered proposals in SynMate's chat, their pick still reading "Create
  // mate": wait for this proposal's card, the newest, before taking its button.
  await expect(screen.getByText(`Save "${name}" as a mate?`)).toBeVisible({ timeout: 60_000 });
  const create = screen.getByText("Create mate", { exact: true }).last();
  await expect(create).toBeVisible({ timeout: 60_000 });
  await app.screenshot("proposal-card");
  await create.tap();
  await expect(screen.getByRole("navigation", "My mates").getByText(name).first()).toBeVisible({
    timeout: 30_000,
  });
  await app.screenshot("proposal-created");
  const { mates: list } = await mates.mates();
  expect(list.map((b) => b.name)).toContain(name);
});

test("Adding a non-git folder offers to make it a repository", async ({ mates, screen, app }) => {
  const folder = nodePath.join(RUN_DIR, `plain-folder-${Date.now()}`);
  nodeFs.mkdirSync(folder, { recursive: true });
  nodeFs.writeFileSync(nodePath.join(folder, "notes.md"), "# notes\n");
  mates.script({
    rules: [
      {
        match: "You are SynMate, the main mate.*ADDPROJ-1",
        steps: [
          { tool: "synara_mate_add_project", args: { path: folder } },
          { say: "That folder is not a repository yet." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await mates.send("ADDPROJ-1 add my notes folder");
  const make = screen.getByText("Make it a repository", { exact: true }).last();
  await expect(make).toBeVisible({ timeout: 60_000 });
  await app.screenshot("git-init-card");
  await make.tap();
  await expect
    .poll(() => nodeFs.existsSync(nodePath.join(folder, ".git")), { timeout: 30_000 })
    .toBe(true);
  await app.screenshot("git-init-done");
});
