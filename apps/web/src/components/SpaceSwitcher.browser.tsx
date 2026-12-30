import "../index.css";

import { SpaceId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { DEFAULT_VOID_SPACE } from "~/lib/spaceGrouping";
import type { Space } from "~/types";
import { SpaceSwitcher } from "./SpaceSwitcher";

afterEach(cleanup);

it("can hide the active Unfiled tab while keeping named tabs keyboard accessible", async () => {
  const work: Space = {
    id: SpaceId.makeUnsafe("work"),
    name: "Work",
    icon: "bag",
    sortOrder: 0,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
  };
  const onSelect = vi.fn();
  const noop = () => {};
  const switcher = (hideUnfiled: boolean) => (
    <SpaceSwitcher
      spaces={[work]}
      activeSpaceId={null}
      activityBySpaceId={new Map()}
      voidSpace={{ ...DEFAULT_VOID_SPACE, name: "Unfiled" }}
      hideUnfiled={hideUnfiled}
      onSelect={onSelect}
      onCreate={noop}
      onEdit={noop}
      onDelete={noop}
      onReorder={noop}
      onRenameSpace={noop}
      onEditVoid={noop}
      onRenameVoid={noop}
      onResetVoid={noop}
      onDropProject={noop}
    />
  );
  const mounted = await render(switcher(false));
  const unfiledTab = page.getByRole("tab", { name: "Unfiled, Unassigned projects" });
  const workTab = page.getByRole("tab", { name: "Work" });
  await expect.element(unfiledTab).toHaveAttribute("aria-selected", "true");

  await mounted.rerender(switcher(true));
  await expect.element(unfiledTab).not.toBeInTheDocument();
  await expect.element(workTab).toHaveAttribute("tabindex", "0");
  expect(onSelect).not.toHaveBeenCalled();
  await workTab.click();
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(work.id);
});
