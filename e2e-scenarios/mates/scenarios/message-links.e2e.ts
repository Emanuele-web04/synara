import { expect, test, type Mate } from "./mates.ts";
import { mateDraft } from "../page.ts";

test("Mate replies use their own accent for file, web and task links", async ({
  app,
  mates,
  browser,
}) => {
  const draft = mateDraft("Iris", "Project documentation");
  const iris = await mates.rpc<Mate>("mates.create", {
    ...draft,
    mascot: { ...draft.mascot, color: "#8b5cf6" },
    requestId: "links-" + Date.now(),
  });
  mates.script({
    rules: [
      {
        match: "Atlas links",
        steps: [
          {
            say: "Ho controllato [README.md](/atlas/README.md) e [version.txt](/atlas/version.txt). Trovi i dettagli nella [documentazione](https://example.com/atlas) e nella [task di verifica](thread://atlas-check).",
          },
        ],
      },
    ],
    fallback: [{ say: "SILENT" }],
  });
  await browser.evaluate(() => {
    localStorage.setItem("synara:mates-intro:v1", JSON.stringify({ seen: true }));
  });
  const linkStyles = () =>
    browser.evaluate(() =>
      Array.from(
        document.querySelectorAll(".mates-shell .bubble--mate .chat-markdown :is(a,button)"),
      )
        .filter((link) =>
          ["README.md", "version.txt", "documentazione", "task di verifica"].includes(
            link.textContent?.trim() ?? "",
          ),
        )
        .map((link) => {
          const style = getComputedStyle(link);
          return [style.color, style.textDecorationLine];
        }),
    );
  for (const mate of [iris, mates.main]) {
    await mates.open(mate);
    await mates.send("Atlas links · Mi mostri i file che hai controllato?");
    const bubble = browser.locator(".mates-shell .bubble--mate .chat-markdown");
    await expect(bubble.getByText("task di verifica")).toBeVisible();
    await expect(browser.locator(".mates-shell .typing")).not.toBeVisible();
    const accent = mate.kind === "main" ? "rgb(43, 42, 48)" : "rgb(139, 92, 246)";
    expect(await linkStyles()).toEqual(Array(4).fill([accent, "none"]));
    await app.screenshot("links-" + mate.kind);
  }
  try {
    await browser.emulateMedia({ colorScheme: "dark" });
    await expect.poll(linkStyles).toEqual(Array(4).fill(["rgb(246, 243, 238)", "none"]));
    await app.screenshot("links-main-dark");
  } finally {
    await browser.emulateMedia({ colorScheme: "light" });
  }
});
