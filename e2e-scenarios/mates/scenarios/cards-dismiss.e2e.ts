import { expect, test } from "./mates.ts";

// A card answered "Not now" stays answered; asking the same thing again must post a fresh card
// the user can answer, not silently reuse the dismissed one.

test("A mate proposal dismissed with Not now can be proposed again and answered", async ({
  mates,
  screen,
  browser,
  app,
}) => {
  const name = `Again ${Date.now() % 100000}`;
  mates.script({
    rules: [
      {
        match: "You are SynMate, the main mate.*REPROPOSE",
        steps: [
          {
            tool: "synara_mate_propose",
            args: { name, role: "Writes release notes", reason: "REPROPOSE reason" },
            saveAs: "card",
          },
          { say: "Proposed it." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  const proposals = () =>
    mates.log().filter((e) => e.event === "tool_result" && e.tool === "synara_mate_propose");
  const card = browser.locator(".choice").filter({ hasText: `Save "${name}" as a mate?` });

  await mates.open();
  await mates.send("REPROPOSE first time");
  await expect(card.first()).toBeVisible({ timeout: 60_000 });
  await card.first().getByRole("button", "Not now").tap();
  await expect(card.first()).toHaveAttribute("class", /choice--done/, { timeout: 30_000 });
  await app.screenshot("proposal-dismissed");

  await mates.send("REPROPOSE second time");
  await expect.poll(() => proposals().length, { timeout: 60_000 }).toBe(2);
  const [first, second] = proposals();
  expect(first!.failed).toBe(false);
  expect(second!.failed).toBe(false);
  const firstId = (first!.result as { cardId: string }).cardId;
  const secondId = (second!.result as { cardId: string }).cardId;
  expect(secondId).not.toBe(firstId);

  // The new card is open and creates the mate; the dismissed one stays dismissed.
  await expect(card).toHaveCount(2, { timeout: 30_000 });
  const fresh = card.last();
  await expect(fresh).not.toHaveAttribute("class", /choice--done/);
  await app.screenshot("proposal-again");
  await fresh.getByText("Create mate", { exact: true }).tap();
  await expect
    .poll(async () => (await mates.mates()).mates.map((b) => b.name), { timeout: 30_000 })
    .toContain(name);
  await expect(card.first()).toHaveAttribute("class", /choice--done/);
  await expect(screen.getByRole("navigation", "My mates").getByText(name).first()).toBeVisible({
    timeout: 30_000,
  });
});

test("A project suggestion dismissed with Not now can be suggested again and answered", async ({
  mates,
  browser,
  app,
}) => {
  mates.script({
    rules: [
      {
        match: "You are SynMate, the main mate.*RESUGGEST",
        steps: [
          { tool: "synara_mate_suggest", args: { projectId: mates.projectId }, saveAs: "card" },
          { say: "Suggested mates." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  const suggestions = () =>
    mates.log().filter((e) => e.event === "tool_result" && e.tool === "synara_mate_suggest");
  const card = browser.locator(".choice").filter({ hasText: "demo-app" });

  await mates.open();
  await mates.send("RESUGGEST first time");
  await expect(card.first()).toBeVisible({ timeout: 60_000 });
  const before = await card.count();
  await card.last().getByRole("button", "Not now").tap();
  await expect(card.last()).toHaveAttribute("class", /choice--done/, { timeout: 30_000 });
  await app.screenshot("suggestion-dismissed");

  await mates.send("RESUGGEST second time");
  await expect.poll(() => suggestions().length, { timeout: 60_000 }).toBe(2);
  const [first, second] = suggestions();
  expect(first!.failed, JSON.stringify(first!.result)).toBe(false);
  expect(second!.failed, JSON.stringify(second!.result)).toBe(false);
  const firstId = (first!.result as { cardId: string }).cardId;
  const secondId = (second!.result as { cardId: string }).cardId;
  expect(secondId).not.toBe(firstId);

  await expect(card).toHaveCount(before + 1, { timeout: 30_000 });
  const fresh = card.last();
  await expect(fresh).not.toHaveAttribute("class", /choice--done/);
  await app.screenshot("suggestion-again");
  // Answer it: Not now again resolves the fresh card, proving it is answerable.
  await fresh.getByRole("button", "Not now").tap();
  await expect(fresh).toHaveAttribute("class", /choice--done/, { timeout: 30_000 });
});
