// FILE: WorkspaceFilePreview.htmlMode.browser.tsx
// Purpose: Browser regressions for standalone HTML file previews — Source-first
//          default, per-file mode memory, sandboxed srcdoc rendering, WebRTC
//          isolation, truncated notice, and desktop-only guard.
// Layer: Focused component integration tests

import "../index.css";

import type { NativeApi, ProjectReadFileResult } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { HtmlFilePreview } from "./HtmlFilePreview";
import { WorkspaceFilePreview, isHtmlPreviewablePath } from "./WorkspaceFilePreview";

vi.mock("~/lib/hosts/workspacePresentation", () => ({
  isDesktopPresentation: true,
  presentationWindow: () => window,
}));

function queryHtmlPreviewFrame(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>("iframe[data-html-file-preview-frame]");
}

const WORKSPACE_ROOT = "/Users/tester/project";
const FILE_A = "demos/page-a.html";
const FILE_B = "demos/page-b.htm";
const FILE_CODE = "src/index.ts";

const FILE_CONTENTS: Record<string, string> = {
  [FILE_A]:
    '<!doctype html><html><body><h1>Page A</h1><script>localStorage.setItem("k","v");parent.postMessage({probe:"page-a",stored:localStorage.getItem("k"),rtc:typeof window.RTCPeerConnection},"*");</script></body></html>',
  [FILE_B]:
    '<!doctype html><html><body><h1>Page B</h1><script>parent.postMessage({probe:"page-b"},"*");</script></body></html>',
  [FILE_CODE]: "export const value = 1;\n",
};

const probes: Array<Record<string, unknown>> = [];
const recordProbe = (event: MessageEvent) => {
  if (event.data && typeof event.data === "object" && "probe" in event.data) {
    probes.push(event.data as Record<string, unknown>);
  }
};
window.addEventListener("message", recordProbe);

function loadedFile(
  relativePath: string,
  overrides: Partial<ProjectReadFileResult> = {},
): ProjectReadFileResult {
  const contents = FILE_CONTENTS[relativePath];
  if (contents === undefined) {
    throw new Error(`Unexpected file read: ${relativePath}`);
  }
  return {
    relativePath,
    contents,
    truncated: false,
    version: `sha256:${"1".repeat(64)}`,
    encoding: "utf8",
    lineEnding: "lf",
    ...overrides,
  };
}

function makeQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  probes.length = 0;
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("recognizes .html and .htm paths case-insensitively", () => {
  expect(isHtmlPreviewablePath("index.html")).toBe(true);
  expect(isHtmlPreviewablePath("nested/report.HTM")).toBe(true);
  expect(isHtmlPreviewablePath("docs/readme.md")).toBe(false);
  expect(isHtmlPreviewablePath("src/app.tsx")).toBe(false);
});

it("opens HTML files in Source by default, renders a sandboxed iframe on Preview, and remembers mode per file", async () => {
  const readFile = vi.fn(async (input: { relativePath: string }) => loadedFile(input.relativePath));
  vi.stubGlobal("nativeApi", { projects: { readFile } } as unknown as NativeApi);
  const queryClient = makeQueryClient();
  const previewRadio = () => page.getByRole("radio", { name: "Preview" });
  const sourceRadio = () => page.getByRole("radio", { name: "Source" });

  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <div style={{ height: 480, display: "flex" }}>
        <WorkspaceFilePreview
          workspaceRoot={WORKSPACE_ROOT}
          filePath={FILE_A}
          markdownPreviewDefault
        />
      </div>
    </QueryClientProvider>,
  );

  try {
    // Even when markdownPreviewDefault is true, HTML files open in Source first.
    await expect.element(page.getByRole("radiogroup", { name: "HTML view" })).toBeVisible();
    await expect.element(sourceRadio()).toHaveAttribute("aria-checked", "true");
    expect(queryHtmlPreviewFrame()).toBeNull();
    expect(probes).toHaveLength(0);

    await previewRadio().click();
    await expect.element(previewRadio()).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => queryHtmlPreviewFrame()).not.toBeNull();

    const iframe = queryHtmlPreviewFrame()!;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");

    await expect
      .poll(() => probes.find((entry) => entry.probe === "page-a"))
      .toMatchObject({
        probe: "page-a",
        stored: "v",
        rtc: "undefined",
      });

    // Switching to another HTML file opens it in Source first without leaking file A's choice.
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <div style={{ height: 480, display: "flex" }}>
          <WorkspaceFilePreview
            workspaceRoot={WORKSPACE_ROOT}
            filePath={FILE_B}
            markdownPreviewDefault
          />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(sourceRadio()).toHaveAttribute("aria-checked", "true");
    expect(queryHtmlPreviewFrame()).toBeNull();

    // Returning to file A restores its remembered Preview choice.
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <div style={{ height: 480, display: "flex" }}>
          <WorkspaceFilePreview
            workspaceRoot={WORKSPACE_ROOT}
            filePath={FILE_A}
            markdownPreviewDefault
          />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(previewRadio()).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => queryHtmlPreviewFrame()).not.toBeNull();

    // Non-HTML source files do not render the switcher.
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <div style={{ height: 480, display: "flex" }}>
          <WorkspaceFilePreview workspaceRoot={WORKSPACE_ROOT} filePath={FILE_CODE} />
        </div>
      </QueryClientProvider>,
    );
    await expect.poll(() => document.querySelector('[role="radiogroup"]')).toBeNull();
  } finally {
    await screen.unmount();
    queryClient.clear();
  }
});

it("shows a notice instead of rendering a truncated HTML file", async () => {
  const readFile = vi.fn(async (input: { relativePath: string }) =>
    loadedFile(input.relativePath, { truncated: true }),
  );
  vi.stubGlobal("nativeApi", { projects: { readFile } } as unknown as NativeApi);
  const queryClient = makeQueryClient();

  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceFilePreview workspaceRoot={WORKSPACE_ROOT} filePath={FILE_A} />
    </QueryClientProvider>,
  );

  try {
    await page.getByRole("radio", { name: "Preview" }).click();
    await expect.element(page.getByText(/too large to preview completely/i)).toBeVisible();
    expect(document.querySelector("iframe[data-html-file-preview-frame]")).toBeNull();
  } finally {
    await screen.unmount();
    queryClient.clear();
  }
});

it("shows a desktop-only notice when previewing HTML outside Synara desktop", async () => {
  const screen = await render(
    <HtmlFilePreview
      html={FILE_CONTENTS[FILE_A]!}
      title="page-a.html"
      truncated={false}
      reloadNonce={0}
      desktopPresentation={false}
    />,
  );

  try {
    await expect
      .element(page.getByText("HTML preview is available in Synara desktop."))
      .toBeVisible();
    expect(queryHtmlPreviewFrame()).toBeNull();
  } finally {
    await screen.unmount();
  }
});
