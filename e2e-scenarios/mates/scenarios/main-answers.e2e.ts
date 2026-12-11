import { expect, test } from "./mates.ts";

test("SynMate answers a quick question in its own chat", async ({ mates, screen, app }) => {
  mates.script({
    rules: [{ match: "PING-ANSWER", steps: [{ say: "PONG from the scripted SynMate." }] }],
    fallback: [{ say: "SILENT" }],
  });
  await mates.open();
  await expect(screen.getByRole("button", "New mate")).toBeVisible();
  await mates.send("PING-ANSWER please reply");

  await expect(screen.getByText("PONG from the scripted SynMate.")).toBeVisible({
    timeout: 60_000,
  });
  const prompt = (await mates.waitForLog((entry) => entry.event === "prompt"))[0]!;
  expect(prompt.text).toContain("PING-ANSWER");
  await app.screenshot("main-answer");
});
