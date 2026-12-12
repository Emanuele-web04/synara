import "../index.css";

import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { SettingsSidebarNav } from "./SettingsSidebarNav";

it("keeps the settings search focus outline on the whole capsule", async () => {
  await render(<SettingsSidebarNav activeSection="profile" onSelectSection={() => {}} />);
  const search = page.getByRole("textbox");
  const input = search.element();
  const capsule = input.closest("[data-slot=input-control]")!;
  const before = capsule.getBoundingClientRect();
  await userEvent.keyboard("{Tab}");
  await expect.element(search).toHaveFocus();
  expect(getComputedStyle(capsule).outlineWidth).toBe("2px");
  expect(capsule.getBoundingClientRect()).toEqual(before);
  const field = input.getBoundingClientRect();
  expect(field.top - before.top).toBeCloseTo(1);
  expect(before.bottom - field.bottom).toBeCloseTo(1);
  await userEvent.keyboard("{Tab}");
  expect(getComputedStyle(capsule).outlineWidth).toBe("0px");
});
