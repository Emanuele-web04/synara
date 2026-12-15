import { describe, expect, it } from "vitest";

import { resolveIconMarkup } from "./workIconMarkup";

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
});
