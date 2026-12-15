import "../index.css";

import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AppRail, railItemGlyphs, type AppRailItem } from "./AppRail";

it("previews destinations without switching the current page", async () => {
  await page.viewport(390, 540);
  let selected = "home";
  const destinations = ["home", "mates", "inbox"] as const;
  const items = destinations.map(
    (id): AppRailItem => ({
      id,
      label: id,
      active: id === "home",
      glyphs: railItemGlyphs(id),
      badge: id === "inbox" ? { text: "2", accessibleLabel: "2 threads need you" } : null,
      preview:
        id === "inbox"
          ? () => [
              { id: "review", content: "Review sidebar changes" },
              { id: "approve", content: "Approve workspace access" },
            ]
          : undefined,
      onSelect: () => {
        selected = id;
      },
    }),
  );
  await render(<AppRail items={items} shortcuts={[]} bottomItems={[]} />);
  const inbox = page.getByRole("button", { name: /Inbox/ });
  expect(inbox.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
  await inbox.hover();
  const preview = page.getByText("Review sidebar changes");
  await expect.element(preview).toBeVisible();
  expect(selected).toBe("home");
  expect(preview.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  await userEvent.keyboard("{Escape}");
  await expect.element(preview).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Home" }).click();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(preview).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(selected).toBe("inbox");
});
