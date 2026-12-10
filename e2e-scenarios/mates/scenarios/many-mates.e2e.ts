import { expect, test } from "./mates.ts";

// New mate is the + beside the sidebar's title, so a long list never pushes it away.
test("With many mates the sidebar's New mate (+) stays reachable", async ({
  mates,
  browser,
  screen,
  app,
}) => {
  const stamp = Date.now() % 100000;
  for (let index = 0; index < 16; index += 1) {
    await mates.mate({ name: `Crowd ${stamp} ${String(index).padStart(2, "0")}` });
  }
  await mates.open();
  await expect(screen.getByRole("button", "New mate")).toBeAttached({ timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await app.screenshot("many-mates");
  const footer = await browser.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "New mate",
    );
    const rect = button?.getBoundingClientRect();
    let scroller: Element | null = button?.parentElement ?? null;
    while (
      scroller &&
      !(
        scroller.scrollHeight > scroller.clientHeight &&
        /(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    return rect
      ? {
          top: rect.top,
          bottom: rect.bottom,
          viewport: window.innerHeight,
          scrollableAncestor: scroller
            ? `${scroller.tagName}.${String(scroller.className).slice(0, 60)}`
            : null,
        }
      : null;
  });
  expect(footer).not.toBeNull();
  expect(footer!.bottom).toBeLessThanOrEqual(footer!.viewport);
  await expect(screen.getByRole("button", "New mate")).toBeVisible();
});
