import { createContext, useContext, useId, useMemo, useState } from "react";
import * as CompilerRuntime from "react/compiler-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProviderKind } from "@synara/contracts";
import { PROVIDER_GLYPHS } from "@synara/profile-ui/provider-icon";

import { PROVIDER_ICON_COMPONENT_BY_PROVIDER, ProviderIcon } from "~/components/ProviderIcon";
import { THREAD_ARCHIVE_ICON } from "~/components/ThreadArchiveActionButton";
import { KNOWN_BRAND_ARTWORK } from "~/lib/brandIcons";
import {
  CheckIcon,
  ClockIcon,
  Columns2Icon,
  ComputerUseIcon,
  DeviceLaptopIcon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitHubIcon,
  HandoffIcon,
  McpIcon,
  MessageCircleIcon,
  RotateCcwIcon,
  TerminalIcon,
  Trash2,
  WorktreeIcon,
} from "~/lib/icons";
import { workEntryLeftIcon } from "~/components/chat/TimelineWorkEntryRow";
import { SLASH_COMMAND_ICONS } from "~/lib/slashCommandIcons";
import { renderStaticMarkup } from "./renderStaticMarkup";

// React Compiler output calls `c` from the compiler runtime; its published types omit it.
const compilerCache = (CompilerRuntime as unknown as { c: (size: number) => unknown[] }).c;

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
      ...Object.entries(PROVIDER_GLYPHS).map(
        ([provider, Glyph]) =>
          [
            `providerGlyph:${provider}`,
            () => <Glyph width={32} height={32} aria-hidden />,
          ] as const,
      ),
      ["work:ComputerUseIcon", () => <ComputerUseIcon width={32} height={32} aria-hidden />],
      ["work:GitHubIcon", () => <GitHubIcon width={32} height={32} aria-hidden />],
      ["work:McpIcon", () => <McpIcon width={32} height={32} aria-hidden />],
      [
        "work:SynaraToolIcon",
        () => {
          const SynaraIcon = workEntryLeftIcon({
            id: "w-synara",
            createdAt: "2026-01-01T00:00:00.000Z",
            label: "Synara tool",
            tone: "tool",
            toolName: "mcp__synara__list_threads",
          });
          return <SynaraIcon width={32} height={32} aria-hidden />;
        },
      ],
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

  it("renders components that call hooks, as React Compiler output does", () => {
    const StrokeContext = createContext("1.5");
    function CompiledGlyph(props: { readonly label: string }): React.ReactElement {
      const $ = compilerCache(2);
      let path: React.ReactElement;
      if ($[0] !== props.label) {
        path = <path d="M0 0" data-label={props.label} />;
        $[0] = props.label;
        $[1] = path;
      } else {
        path = $[1] as React.ReactElement;
      }
      return path;
    }
    function HookGlyph() {
      const id = useId();
      const stroke = useContext(StrokeContext);
      const [fill] = useState(() => "none");
      const label = useMemo(() => "glyph", []);
      return (
        <svg fill={fill} strokeWidth={stroke} aria-labelledby={id}>
          <CompiledGlyph label={label} />
        </svg>
      );
    }

    expect(renderStaticMarkup(<HookGlyph />)).toMatch(
      /^<svg fill="none" stroke-width="1\.5" aria-labelledby="[^"]+"><path d="M0 0" data-label="glyph"><\/path><\/svg>$/u,
    );
    expect(
      renderStaticMarkup(
        <StrokeContext value="2">
          <HookGlyph />
        </StrokeContext>,
      ),
    ).toContain('stroke-width="2"');
    expect(renderStaticMarkup(<HookGlyph />)).toContain('stroke-width="1.5"');
  });
});
