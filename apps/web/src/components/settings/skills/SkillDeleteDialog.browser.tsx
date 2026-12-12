// FILE: SkillDeleteDialog.browser.tsx
// Purpose: Verifies the trash confirmation clears a previous failure when it reopens.
// Layer: Settings UI browser tests

import "../../../index.css";

import { page } from "vitest/browser";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { SkillDeleteDialog } from "./SkillDeleteDialog";
import type { SkillManagerEntry } from "../skillsSettingsModel";

function entry(key: string, name: string): SkillManagerEntry {
  return {
    key,
    name,
    displayName: name,
    actionCopy: {
      directory: `/Users/test/.synara/skills/${key}`,
      path: `/Users/test/.synara/skills/${key}/SKILL.md`,
    },
  } as unknown as SkillManagerEntry;
}

const noop = () => {};

afterEach(() => {
  cleanup();
});

it("does not show the previous delete error after reopening for another skill", async () => {
  const failingDelete = vi.fn(async () => {
    throw new Error("Delete failed for this run.");
  });
  const screen = await render(
    <SkillDeleteDialog
      entry={entry("alpha", "Alpha")}
      open
      onOpenChange={noop}
      onDelete={failingDelete}
    />,
  );

  await page.getByRole("button", { name: "Move to trash" }).click();
  await expect.element(page.getByText("Delete failed for this run.")).toBeVisible();

  await screen.rerender(
    <SkillDeleteDialog
      entry={entry("alpha", "Alpha")}
      open={false}
      onOpenChange={noop}
      onDelete={failingDelete}
    />,
  );
  await screen.rerender(
    <SkillDeleteDialog
      entry={entry("beta", "Beta")}
      open
      onOpenChange={noop}
      onDelete={failingDelete}
    />,
  );

  expect(document.body.textContent).not.toContain("Delete failed for this run.");
  await expect.element(page.getByText("Delete Beta?")).toBeVisible();
});
