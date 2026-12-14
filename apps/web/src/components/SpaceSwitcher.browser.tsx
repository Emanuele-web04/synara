import { SpaceId } from "@synara/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { DEFAULT_VOID_SPACE } from "~/lib/spaceGrouping";
import type { Space } from "~/types";
import {
  PROJECT_SPACE_DRAG_MIME,
  REMOTE_PROJECT_SPACE_DRAG_MIME,
  SpaceSwitcher,
} from "./SpaceSwitcher";

const spaces: Space[] = ["Personal", "Work"].map((name, index) => ({
  id: SpaceId.makeUnsafe(name.toLowerCase()),
  name,
  icon: "bag",
  sortOrder: index,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}));

function fixture() {
  return {
    spaces,
    activeSpaceId: null,
    allProjects: true,
    activityBySpaceId: new Map(),
    voidSpace: DEFAULT_VOID_SPACE,
    onSelectAllProjects: vi.fn(),
    onSelect: vi.fn(),
    onCreate: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onReorder: vi.fn(),
    onEditVoid: vi.fn(),
    onResetVoid: vi.fn(),
    onDropProject: vi.fn(),
    onDropRemoteProject: vi.fn(),
  };
}

it("identifies the active Space and updates the project count", async () => {
  const props = fixture();
  const view = await render(
    <SpaceSwitcher {...props} allProjects={false} activeSpaceId={spaces[1]!.id} projectCount={2} />,
  );
  const trigger = page.getByRole("button", { name: "Spaces, Work" });
  await expect.element(trigger).toHaveTextContent("Space · 2 projects");
  await view.rerender(
    <SpaceSwitcher {...props} allProjects={false} activeSpaceId={spaces[1]!.id} projectCount={1} />,
  );
  await expect.element(trigger).toHaveTextContent("Space · 1 project");
});
it("offers the first space without requiring a project or an existing space", async () => {
  const props = fixture();
  await render(<SpaceSwitcher {...props} spaces={[]} />);
  await page.getByRole("button", { name: /All projects/ }).click();
  await page.getByRole("menuitem", { name: "New space" }).click();
  expect(props.onCreate).toHaveBeenCalledOnce();
});

it("keeps all projects separate from unassigned and waits for keyboard activation", async () => {
  const props = fixture();
  const view = await render(<SpaceSwitcher {...props} />);
  const button = page.getByRole("button", { name: /Spaces/ });
  await userEvent.keyboard("{Tab}{Enter}");
  const all = page.getByRole("menuitemradio", { name: "All projects" });
  await expect.element(all).toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Home}{ArrowDown}");
  expect(props.onSelect).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(props.onSelect).toHaveBeenCalledWith(null);
  await expect.element(button).toHaveFocus();
  await view.rerender(<SpaceSwitcher {...props} allProjects={false} />);
  await expect.element(button).toHaveTextContent("Unassigned");
  await button.click();
  await all.click();
  expect(props.onSelectAllProjects).toHaveBeenCalledOnce();
  await button.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(button).toHaveFocus();
});

it("opens on a project drag and accepts both local and remote drops without switching spaces", async () => {
  const props = fixture();
  await render(<SpaceSwitcher {...props} />);
  const trigger = page.getByRole("button", { name: /All projects/ });
  for (const [type, payload, name] of [
    [PROJECT_SPACE_DRAG_MIME, JSON.stringify({ projectId: "local" }), "Work"],
    [REMOTE_PROJECT_SPACE_DRAG_MIME, "remote:project", "Unassigned"],
  ] as const) {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData(type, payload);
    const drag = (event: string) =>
      new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer });
    trigger.element().dispatchEvent(drag("dragenter"));
    const target = page.getByRole("menuitemradio", { name });
    await expect.element(target).toBeVisible();
    target.element().dispatchEvent(drag("dragenter"));
    expect(target.element().dispatchEvent(drag("dragover"))).toBe(false);
    target.element().dispatchEvent(drag("drop"));
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  }
  expect(props.onDropProject).toHaveBeenCalledWith("local", "work");
  expect(props.onDropRemoteProject).toHaveBeenCalledWith("remote:project", null);
  expect(props.onSelect).not.toHaveBeenCalled();
});

it("offers accessible reordering and editing without changing the current space", async () => {
  const props = fixture();
  await render(<SpaceSwitcher {...props} />);
  await page.getByRole("button", { name: /All projects/ }).click();
  await page.getByRole("menuitem", { name: "Manage spaces" }).click();
  const dialog = page.getByRole("dialog", { name: "Manage spaces" });
  await expect.element(dialog.getByRole("button", { name: "Move up, Personal" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Move up, Work" }).click();
  expect(props.onReorder).toHaveBeenCalledWith(["work", "personal"], "work");
  await dialog.getByRole("button", { name: "Edit space, Work" }).click();
  expect(props.onEdit).toHaveBeenCalledWith(spaces[1]);
  expect(props.onSelect).not.toHaveBeenCalled();
});
