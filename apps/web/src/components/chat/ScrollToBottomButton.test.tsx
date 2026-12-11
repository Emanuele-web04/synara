import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ScrollToBottomButton } from "./ScrollToBottomButton";

describe("ScrollToBottomButton", () => {
  it("is reachable while visible", () => {
    const markup = renderToStaticMarkup(<ScrollToBottomButton visible onClick={() => {}} />);
    expect(markup).toContain('aria-label="Scroll to bottom"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('aria-hidden="false"');
    expect(markup).toContain("pointer-events-auto");
    expect(markup).toContain("opacity-100");
  });

  it("stays mounted but inert while hidden", () => {
    const markup = renderToStaticMarkup(
      <ScrollToBottomButton visible={false} onClick={() => {}} />,
    );
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain("pointer-events-auto");
    expect(markup).toContain("opacity-0");
  });

  it("puts the frame's insets on the frame", () => {
    const markup = renderToStaticMarkup(
      <ScrollToBottomButton visible onClick={() => {}} frameStyle={{ bottom: 96 }} />,
    );
    expect(markup).toContain('style="bottom:96px"');
  });
});
