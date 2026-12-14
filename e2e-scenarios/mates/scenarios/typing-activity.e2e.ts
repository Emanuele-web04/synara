import { expect, test } from "./mates.ts";

test("SynMate's typing row follows its live activity until the answer streams", async ({
  app,
  browser,
  mates,
  screen,
}) => {
  const file = "src/preferences.ts";
  const holdMs = 4_000;
  mates.script({
    rules: [
      {
        match: "TYPING-ACTIVITY",
        steps: [
          { sleepMs: 5_000 },
          { work: { title: "Read File", kind: "read", holdMs, locations: [{ path: file }] } },
          { work: { title: "Find", kind: "search", holdMs, rawInput: { pattern: "theme" } } },
          { work: { title: "Edit File", kind: "edit", holdMs, locations: [{ path: file }] } },
          {
            work: {
              title: "Terminal",
              kind: "execute",
              holdMs,
              rawInput: { command: "bun run test" },
            },
          },
          { say: "The theme preference is updated." },
          { sleepMs: holdMs },
          { say: " The checks passed." },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });

  await browser.evaluate(() => {
    localStorage.setItem("synara:mates-intro:v1", JSON.stringify({ seen: true }));
  });
  await mates.open();
  await mates.send("TYPING-ACTIVITY Please update the theme preference and verify it.");

  const typing = browser.locator('.mates-shell .typing[role="status"]');
  const activity = browser.locator('.mates-shell .typing[role="status"] .typing__doing');
  await expect(activity).toHaveText("Reading your message");
  await browser.evaluate(() => {
    document.querySelector(".mates-shell .typing")?.setAttribute("data-initial-row", "true");
  });
  await app.screenshot("mate-typing-reading-message");
  await expect(activity).toHaveText("Reviewing the context");
  await expect(activity).toHaveText("Working on your request");
  await expect(activity).toHaveText("Reading preferences.ts");
  await expect(typing).toHaveAttribute("data-initial-row", "true");
  await app.screenshot("mate-typing-reading-file");
  await expect(activity).toHaveText("Searching for “theme”");
  await expect(activity).toHaveText("Editing preferences.ts");
  await expect(activity).toHaveText("Running the tests");
  await app.screenshot("mate-typing-running-tests");

  await expect(screen.getByText("The theme preference is updated.", { exact: true })).toBeVisible();
  await expect(typing).not.toBeVisible();
  await app.screenshot("mate-typing-streaming-answer");
  await expect(
    screen.getByText("The theme preference is updated. The checks passed."),
  ).toBeVisible();
});
