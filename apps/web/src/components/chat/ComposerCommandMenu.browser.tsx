import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { ComposerCommandMenu, type ComposerCommandItem } from "./ComposerCommandMenu";

async function mountMenu(input: {
  isLoading: boolean;
  triggerKind: "mention" | "skill" | "slash-command" | null;
  emptyStateText?: string;
  items?: ComposerCommandItem[];
  onSelect?: (item: ComposerCommandItem) => void;
}) {
  const host = document.createElement("div");
  document.body.append(host);
  const screen = await render(
    <ComposerCommandMenu
      items={input.items ?? []}
      resolvedTheme="dark"
      isLoading={input.isLoading}
      triggerKind={input.triggerKind}
      {...(input.emptyStateText === undefined ? {} : { emptyStateText: input.emptyStateText })}
      activeItemId={null}
      onHighlightedItemChange={vi.fn()}
      onSelect={input.onSelect ?? vi.fn()}
    />,
    { container: host },
  );

  return {
    cleanup: async () => {
      await screen.unmount();
      host.remove();
    },
  };
}

describe("ComposerCommandMenu empty states", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("uses the supplied empty copy after loading completes", async () => {
    const menu = await mountMenu({
      isLoading: false,
      triggerKind: "slash-command",
      emptyStateText: "No commands are available for this provider.",
    });

    try {
      await expect
        .element(page.getByText("No commands are available for this provider.", { exact: true }))
        .toBeVisible();
      expect(document.body.textContent).not.toContain("Loading commands...");
    } finally {
      await menu.cleanup();
    }
  });
});

describe("ComposerCommandMenu provider command notices", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("explains an unavailable provider command from a warning tooltip", async () => {
    const notice = "/design needs Claude Artifacts, which are off in Synara sessions by default.";
    const summary = "Artifacts are off. Turn them on in Settings.";
    const menu = await mountMenu({
      isLoading: false,
      triggerKind: "slash-command",
      items: [
        {
          id: "provider-command:claudeAgent:design",
          type: "provider-native-command",
          provider: "claudeAgent",
          command: "design",
          label: "/design",
          description: "Make a new Design artifact from a brief",
          notice: { summary, detail: notice },
        },
        {
          id: "provider-command:claudeAgent:compact",
          type: "provider-native-command",
          provider: "claudeAgent",
          command: "compact",
          label: "/compact",
          description: "Compact context",
        },
      ],
    });

    try {
      // Readable from the row alone, since keyboard use never focuses the icon.
      await expect.element(page.getByText(summary, { exact: true })).toBeVisible();
      const badge = page.getByRole("img", { name: notice });
      await expect.element(badge).toBeVisible();
      expect(document.querySelectorAll('[role="img"][aria-label]').length).toBe(1);
      await badge.hover();
      await expect.element(page.getByText(notice, { exact: true })).toBeVisible();
    } finally {
      await menu.cleanup();
    }
  });
});

describe("ComposerCommandMenu Mate mentions", () => {
  it("shows a separate Mates group and selects the stored Mate reference", async () => {
    const onSelect = vi.fn();
    const item = {
      id: "mate:design",
      type: "mate",
      mention: { name: "Design Engineer", path: "mate://design" },
      label: "Design Engineer",
      description: "UI design",
    } satisfies ComposerCommandItem;
    const menu = await mountMenu({
      isLoading: false,
      triggerKind: "mention",
      items: [item],
      onSelect,
    });
    try {
      await expect.element(page.getByText("Mates", { exact: true })).toBeVisible();
      await page.getByText(item.label, { exact: true }).click();
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(item);
    } finally {
      await menu.cleanup();
    }
  });
});
