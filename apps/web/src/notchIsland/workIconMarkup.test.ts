import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { workEntryLeftIcon } from "~/components/chat/TimelineWorkEntryRow";
import { ComputerUseIcon, GitHubIcon, McpIcon } from "~/lib/icons";
import { resolveIconMarkup, workIconMarkup } from "./workIconMarkup";

describe("resolveIconMarkup", () => {
  it("keeps an svg and gives its ink a fixed colour", () => {
    expect(
      resolveIconMarkup('<svg width="32" height="32" stroke="currentColor"><path d="M0 0"/></svg>'),
    ).toEqual({
      kind: "svg",
      svg: '<svg width="32" height="32" stroke="#8A8A8A"><path d="M0 0"/></svg>',
    });
  });

  it("gives an svg sized in em a pixel size, on its root only", () => {
    expect(
      resolveIconMarkup(
        '<svg viewBox="0 0 24 24" height="1em" width="1em"><rect width="1em"/></svg>',
      ),
    ).toEqual({
      kind: "svg",
      svg: '<svg viewBox="0 0 24 24" height="32" width="32"><rect width="1em"/></svg>',
    });
  });

  it("finds the image behind a masked glyph", () => {
    expect(
      resolveIconMarkup(
        '<span style="-webkit-mask:url(&quot;/central-icons-reversed/pencil.svg&quot;) center / contain no-repeat;mask:url(&quot;/central-icons-reversed/pencil.svg&quot;) center / contain no-repeat"></span>',
      ),
    ).toEqual({ kind: "mask", url: "/central-icons-reversed/pencil.svg" });
  });

  it("refuses anything else", () => {
    expect(resolveIconMarkup("<span></span>")).toBeNull();
    expect(resolveIconMarkup("<svg")).toBeNull();
  });

  it("renders actual custom work icons through renderStaticMarkup", () => {
    const SynaraIcon = workEntryLeftIcon({
      id: "w-synara",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "Synara tool",
      tone: "tool",
      toolName: "mcp__synara__list_threads",
    });

    for (const Icon of [ComputerUseIcon, GitHubIcon, McpIcon, SynaraIcon]) {
      const result = workIconMarkup(Icon);
      expect(result).toEqual({
        key: expect.stringMatching(/^work-\d+$/),
        svg: expect.stringMatching(/^<svg\b/),
      });
      expect(result?.svg).not.toContain("currentColor");
    }

    function SampleIcon(props: { width?: number | string; height?: number | string }) {
      return createElement(
        "svg",
        { width: props.width, height: props.height, stroke: "currentColor" },
        createElement("path", { d: "M0 0" }),
      );
    }

    expect(workIconMarkup(SampleIcon)).toEqual({
      key: expect.stringMatching(/^work-\d+$/),
      svg: '<svg width="32" height="32" stroke="#8A8A8A"><path d="M0 0"></path></svg>',
    });
  });
});
