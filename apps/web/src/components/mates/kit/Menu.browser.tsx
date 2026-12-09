import "../../../index.css";
import "./holobot.css";

import { page } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { Menu } from "./Menu";

const noop = () => {};

describe("Menu", () => {
  it("announces a checklist item as a checkbox and a single choice as a radio", async () => {
    await render(
      <Menu
        label="Projects"
        trigger={<button type="button">Projects</button>}
        items={[
          { id: "all", label: "All projects", checked: false, onSelect: noop },
          { id: "web", label: "Web", checked: true, keepOpen: true, onSelect: noop },
          { id: "api", label: "API", checked: false, keepOpen: true, onSelect: noop },
          { id: "open", label: "Open settings", onSelect: noop },
        ]}
      />,
    );
    await page.getByRole("button", { name: "Projects" }).click();
    await expect.element(page.getByRole("menuitemradio", { name: "All projects" })).toBeVisible();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Web" }))
      .toHaveAttribute("aria-checked", "true");
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "API" }))
      .toHaveAttribute("aria-checked", "false");
    await expect.element(page.getByRole("menuitem", { name: "Open settings" })).toBeVisible();
  });
});
