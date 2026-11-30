import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CANVAS_PAGE_ICONS, type ProviderKind } from "@synara/contracts";

import { PROVIDER_ICON_COMPONENT_BY_PROVIDER, ProviderIcon } from "~/components/ProviderIcon";
import { THREAD_ARCHIVE_ICON } from "~/components/ThreadArchiveActionButton";
import { KNOWN_BRAND_ARTWORK } from "~/lib/brandIcons";
import {
  CheckIcon,
  ClockIcon,
  Columns2Icon,
  DeviceLaptopIcon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  HandoffIcon,
  MessageCircleIcon,
  RotateCcwIcon,
  TerminalIcon,
  Trash2,
  WorktreeIcon,
} from "~/lib/icons";
import { SLASH_COMMAND_ICONS } from "~/lib/slashCommandIcons";
import { CANVAS_PAGE_ICON_OPTIONS } from "~/components/canvas/canvasPageIcons";
import { THREAD_CONTEXT_MENU_ICONS } from "./contextMenuIcons";
import { renderStaticMarkup } from "./renderStaticMarkup";

describe("renderStaticMarkup", () => {
  it("matches react-dom/server output across all icon libraries used in Synara", () => {
    const cases: Array<readonly [string, () => React.ReactElement]> = [
      ["HandoffIcon", () => <HandoffIcon />],
      ["GitBranchIcon", () => <GitBranchIcon />],
      ["DeviceLaptopIcon", () => <DeviceLaptopIcon />],
      ["WorktreeIcon", () => <WorktreeIcon />],
      ["FolderOpenIcon", () => <FolderOpenIcon />],
      ["ClockIcon", () => <ClockIcon />],
      ["TerminalIcon", () => <TerminalIcon />],
      ["THREAD_ARCHIVE_ICON", () => <THREAD_ARCHIVE_ICON size={24} />],
      ["Trash2", () => <Trash2 />],
      ["FolderIcon", () => <FolderIcon aria-hidden="true" className="size-3.5" />],
      ["CheckIcon", () => <CheckIcon />],
      ["Columns2Icon", () => <Columns2Icon />],
      ["RotateCcwIcon", () => <RotateCcwIcon />],
      ...Object.entries(KNOWN_BRAND_ARTWORK).map(([key, artwork]) => {
        const Icon = artwork.icon;
        return [
          `brand:${key}`,
          () => <Icon aria-hidden="true" className="size-full" style={{ color: artwork.color }} />,
        ] as const;
      }),
      ...(Object.keys(PROVIDER_ICON_COMPONENT_BY_PROVIDER) as ProviderKind[]).map(
        (provider) =>
          [
            `provider:${provider}`,
            () => (
              <ProviderIcon
                provider={provider}
                className="size-full"
                fallback={<MessageCircleIcon className="size-full" />}
              />
            ),
          ] as const,
      ),
      ...Object.entries(SLASH_COMMAND_ICONS).map(
        ([cmd, Icon]) =>
          [`slash:${cmd}`, () => <Icon aria-hidden="true" className="size-3.5" />] as const,
      ),
    ];

    for (const [label, renderElement] of cases) {
      const element = renderElement();
      // React 19's SSR renderer prepends `<link rel="preload" as="image" .../>`
      // before `<img>` tags, which isn't desired inside imperative DOM chips.
      const expected = renderToStaticMarkup(element).replace(
        /^<link rel="preload" as="image"[^>]*\/>/u,
        "",
      );
      expect(renderStaticMarkup(element), label).toBe(expected);
    }
  });

  it("lazily produces valid SVG markup for context menu and canvas page icons", () => {
    expect(THREAD_CONTEXT_MENU_ICONS.handoff).toContain("<svg");
    expect(THREAD_CONTEXT_MENU_ICONS.archive).toContain("<svg");
    expect(THREAD_CONTEXT_MENU_ICONS.delete).toContain("<svg");
    expect(CANVAS_PAGE_ICON_OPTIONS).toHaveLength(CANVAS_PAGE_ICONS.length);
    for (const option of CANVAS_PAGE_ICON_OPTIONS) {
      expect(option.menuIcon).toContain("<svg");
    }
  });
});
