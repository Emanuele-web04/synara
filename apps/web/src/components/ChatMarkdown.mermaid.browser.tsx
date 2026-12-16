// FILE: ChatMarkdown.mermaid.browser.tsx
// Purpose: Browser regression for Mermaid fences: settled rendering, source
//          fallback, in-thread find, and application-owned security settings.
// Layer: Focused component integration tests

import "../index.css";

import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import ChatMarkdown from "./ChatMarkdown";

afterEach(() => {
  vi.restoreAllMocks();
});

const diagram = "flowchart LR\n  accTitle: Review flow\n  A[Ready] --> B[Review]";
const fenceWith = (info: string, code: string) => "```" + info + "\n" + code + "\n```";
const fence = (code: string) => `\`\`\`mermaid\n${code}\n\`\`\``;

function renderedImage(title: string): HTMLImageElement | null {
  return document.querySelector<HTMLImageElement>(`.chat-markdown img[alt="${title}"]`);
}

async function settledSvg(title: string): Promise<string> {
  await expect
    .poll(() => Boolean(renderedImage(title)?.complete && renderedImage(title)!.naturalWidth > 0), {
      timeout: 15_000,
    })
    .toBe(true);
  return fetch(renderedImage(title)!.src).then((response) => response.text());
}

it("renders a settled fence, keeps source copying, and yields to in-thread find", async () => {
  const text = fence(diagram);
  const screen = await render(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
  try {
    expect(renderedImage("Review flow")).toBeNull();
    expect(document.querySelector(".chat-markdown pre")?.textContent).toContain("flowchart LR");

    await screen.rerender(<ChatMarkdown text={text} cwd={undefined} />);
    const svg = await settledSvg("Review flow");
    expect(svg).toContain("Ready");
    expect(svg).toContain("Review");
    expect(document.querySelector(".chat-markdown-codeblock")).not.toBeNull();
    expect(document.querySelector('[data-slot="mermaid-diagram-canvas"] svg')).toBeNull();
    // The wrap control would toggle nothing on an image, so the card omits it.
    expect(document.querySelectorAll(".chat-markdown-codeblock__actions button")).toHaveLength(1);

    await screen.rerender(<ChatMarkdown text={text} cwd={undefined} findQuery="Ready" />);
    await expect.poll(() => renderedImage("Review flow"), { timeout: 15_000 }).toBeNull();
    await expect
      .poll(() => document.querySelector("[data-chat-find-match]")?.textContent)
      .toBe("Ready");
  } finally {
    await screen.unmount();
  }
});

it("keeps invalid source without breaking the following diagram", async () => {
  const invalid = "flowchart LR\nUnfinished[";
  const screen = await render(
    <ChatMarkdown text={`${fence(invalid)}\n\n${fence(diagram)}`} cwd={undefined} />,
  );
  try {
    await settledSvg("Review flow");
    expect(document.querySelector(".chat-markdown")?.textContent).toContain("Unfinished[");
    expect(renderedImage("Review flow")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Syntax error in text");
    expect(document.querySelector('[id^="synara-mermaid-"]')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it("does not let diagram directives enable active HTML, links or application CSS", async () => {
  const source = [
    '%%{init: {"securityLevel":"loose","htmlLabels":true,"themeCSS":"body { opacity: 0 }"}}%%',
    "flowchart LR",
    "accTitle: Untrusted diagram",
    "A[Ready] --> B[Safe]",
    'click B "javascript:alert(1)"',
  ].join("\n");
  const hostileLabel =
    'flowchart LR\n  accTitle: Hostile label\n  X["<img src=x onerror=alert(1)>"] --> Y[Safe]';
  const screen = await render(
    <ChatMarkdown text={`${fence(hostileLabel)}\n\n${fence(source)}`} cwd={undefined} />,
  );
  try {
    const directiveSvg = await settledSvg("Untrusted diagram");
    const labelSvg = await settledSvg("Hostile label");
    for (const svg of [directiveSvg, labelSvg]) {
      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      // foreignObject would mean the htmlLabels directive got through the secure list.
      expect(
        parsed.querySelector("script, iframe, foreignObject, [onerror], [onclick], a[href]"),
      ).toBeNull();
    }
    expect(document.querySelector(".chat-markdown script, .chat-markdown iframe")).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it("matches the fence language without regard to casing but keeps file references as source", async () => {
  const capitalized = fenceWith("Mermaid", diagram);
  const fileReference = fenceWith(
    "docs/flow.mmd",
    "flowchart LR\n  accTitle: File flow\n  A[File] --> B[Source]",
  );
  const screen = await render(
    <ChatMarkdown text={`${capitalized}\n\n${fileReference}`} cwd={undefined} />,
  );
  try {
    await settledSvg("Review flow");
    expect(renderedImage("File flow")).toBeNull();
    expect(document.querySelector(".chat-markdown pre")?.textContent).toContain("File flow");
  } finally {
    await screen.unmount();
  }
});

it("keeps image-backed flowcharts as source without starting the image load", async () => {
  const imageUrl = "https://example.invalid/mermaid-image.png";
  const source = `flowchart LR\n  A@{ img: "${imageUrl}", w: 40, h: 40 } --> B`;
  const nativeSourceSetter = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "src",
  )?.set;
  if (!nativeSourceSetter) {
    throw new Error("Missing native image source setter");
  }
  let imageRequests = 0;
  vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (
    this: HTMLImageElement,
    value: string,
  ) {
    if (value === imageUrl) {
      imageRequests += 1;
      return;
    }
    nativeSourceSetter.call(this, value);
  });
  const decode = vi
    .spyOn(HTMLImageElement.prototype, "decode")
    .mockImplementation(() => new Promise<void>(() => {}));
  const screen = await render(
    <ChatMarkdown text={`${fence(source)}\n\n${fence(diagram)}`} cwd={undefined} />,
  );
  try {
    await settledSvg("Review flow");
    expect(imageRequests).toBe(0);
    expect(decode).not.toHaveBeenCalled();
    expect(document.querySelector(".chat-markdown")?.textContent).toContain("img:");
  } finally {
    await screen.unmount();
  }
});

it("keeps image-backed sequences as source and renders sequences with embedded icons", async () => {
  const withImage = [
    "sequenceDiagram",
    "  accTitle: Image-backed sequence",
    "  participant A as Alice",
    '  properties A: {"icon":"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"}',
    "  A->>B: Ready",
  ].join("\n");
  const withEmbeddedIcon = [
    "sequenceDiagram",
    "  accTitle: Local sequence",
    "  participant A as Alice",
    '  properties A: {"icon":"@computer"}',
    "  A->>B: Ready",
  ].join("\n");
  const screen = await render(
    <ChatMarkdown text={`${fence(withImage)}\n\n${fence(withEmbeddedIcon)}`} cwd={undefined} />,
  );
  try {
    expect(await settledSvg("Local sequence")).toContain("Ready");
    expect(renderedImage("Image-backed sequence")).toBeNull();
    expect(document.querySelector(".chat-markdown pre")?.textContent).toContain("data:image/gif");
    expect(document.querySelector('[id^="synara-mermaid-"]')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it("waits to render until the diagram is near the viewport", async () => {
  const screen = await render(
    <div>
      <div style={{ height: "3000px" }} />
      <ChatMarkdown text={fence(diagram)} cwd={undefined} />
    </div>,
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(renderedImage("Review flow")).toBeNull();
    document.querySelector(".chat-markdown")?.scrollIntoView();
    await settledSvg("Review flow");
  } finally {
    await screen.unmount();
  }
});

it("zooms the diagram and resets it to fit", async () => {
  const screen = await render(<ChatMarkdown text={fence(diagram)} cwd={undefined} />);
  try {
    await settledSvg("Review flow");
    const canvas = document.querySelector<HTMLElement>('[data-slot="mermaid-diagram-canvas"]')!;
    const image = renderedImage("Review flow")!;
    const fittedWidth = image.offsetWidth;
    const reset = document.querySelector<HTMLElement>('[aria-label="Reset zoom"]')!;
    expect(reset.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      canvas.getBoundingClientRect().top,
    );
    expect(canvas.className).not.toContain("cursor-grab");

    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => canvas.dataset.zoom).toBe("1.25");
    expect(canvas.className).toContain("cursor-grab");
    expect(document.querySelector('[aria-label="Reset zoom"]')?.textContent).toBe("125%");
    // Zoom must grow the layout size; a raster-stretched CSS scale would pass the
    // percentage assertions above but blur the SVG.
    expect(image.offsetWidth).toBeGreaterThan(fittedWidth);
    expect(image.style.width.endsWith("px")).toBe(true);
    expect(image.style.transform).not.toContain("scale(");

    await page.getByRole("button", { name: "Reset zoom" }).click();
    await expect.poll(() => canvas.dataset.zoom).toBe("1");
    expect(document.querySelector('[aria-label="Reset zoom"]')?.textContent).toBe("100%");
    await expect.poll(() => image.offsetWidth).toBe(fittedWidth);
  } finally {
    await screen.unmount();
  }
});

it("opens the diagram full screen and closes it", async () => {
  const screen = await render(<ChatMarkdown text={fence(diagram)} cwd={undefined} />);
  try {
    await settledSvg("Review flow");
    await page.getByRole("button", { name: "Open full screen" }).click();
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(1);
    await expect.poll(() => document.querySelectorAll('img[alt="Review flow"]').length).toBe(2);

    await page.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(0);
    await expect.poll(() => document.querySelectorAll('img[alt="Review flow"]').length).toBe(1);
  } finally {
    await screen.unmount();
  }
});

it("pans the zoomed diagram while the canvas shows the grab cursor", async () => {
  const wide =
    "flowchart LR\n  accTitle: Wide flow\n  A[A long first label] --> B[A long second label] --> C[A third label]";
  const screen = await render(
    <ChatMarkdown text={fence(wide)} cwd={undefined} className="max-w-[480px]" />,
  );
  try {
    await settledSvg("Wide flow");
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    await zoomIn.click();
    await expect
      .poll(() => document.querySelector('[aria-label="Reset zoom"]')?.textContent)
      .toBe("125%");
    await zoomIn.click();
    await expect
      .poll(() => document.querySelector('[aria-label="Reset zoom"]')?.textContent)
      .toBe("150%");

    const canvas = document.querySelector<HTMLElement>('[data-slot="mermaid-diagram-canvas"]')!;
    const image = renderedImage("Wide flow")!;
    const before = image.style.transform;
    const pointer = { bubbles: true, pointerId: 7, isPrimary: true, clientX: 120, clientY: 120 };
    canvas.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, button: 0 }));
    canvas.dispatchEvent(
      new PointerEvent("pointermove", { ...pointer, clientX: 150, clientY: 135 }),
    );
    canvas.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: 150, clientY: 135 }));
    await expect.poll(() => image.style.transform).not.toBe(before);
  } finally {
    await screen.unmount();
  }
});

it("keeps a tall inline diagram fully visible", async () => {
  const sequence = [
    "sequenceDiagram",
    "  accTitle: Tall sequence",
    "  participant U as User",
    "  participant S as Synara",
    "  U->>S: Open the file preview",
    "  S-->>U: Render the diagram",
    "  S->>S: Lay the diagram out",
    "  S-->>U: Show the controls",
  ].join("\n");
  const screen = await render(<ChatMarkdown text={fence(sequence)} cwd={undefined} />);
  try {
    await settledSvg("Tall sequence");
    const canvas = document.querySelector<HTMLElement>('[data-slot="mermaid-diagram-canvas"]')!;
    const image = renderedImage("Tall sequence")!;
    expect(canvas.clientHeight).toBeGreaterThan(0);
    expect(image.offsetHeight).toBeLessThanOrEqual(canvas.clientHeight + 1);
  } finally {
    await screen.unmount();
  }
});

it("pans the zoomed diagram with the arrow keys", async () => {
  const wide =
    "flowchart LR\n  accTitle: Wide flow\n  A[A long first label] --> B[A long second label] --> C[A third label]";
  const screen = await render(
    <ChatMarkdown text={fence(wide)} cwd={undefined} className="max-w-[480px]" />,
  );
  try {
    await settledSvg("Wide flow");
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    await zoomIn.click();
    await zoomIn.click();
    await expect
      .poll(() => document.querySelector('[aria-label="Reset zoom"]')?.textContent)
      .toBe("150%");

    const canvas = document.querySelector<HTMLElement>('[data-slot="mermaid-diagram-canvas"]')!;
    const image = renderedImage("Wide flow")!;
    canvas.focus();
    expect(document.activeElement).toBe(canvas);
    const before = image.style.transform;
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await expect.poll(() => image.style.transform).not.toBe(before);
  } finally {
    await screen.unmount();
  }
});
