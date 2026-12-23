import "../../index.css";

import type { CanvasAsset, CanvasWork, DesignFrame, ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, renderHook } from "vitest-browser-react";

const native = vi.hoisted(() => ({
  canvas: { getAsset: vi.fn(), setChatSelection: vi.fn() },
}));
vi.mock("../../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => native,
  readNativeApi: () => undefined,
}));

import { designFontMap } from "../../lib/designCanvas";
import { useCanvasFonts, useCanvasPreviewContext } from "./canvasAssets";
import { CanvasFrameStrip } from "./CanvasFrameStrip";
import { CanvasSelectionCard, useCanvasSelectionCard } from "./CanvasSelectionChip";
import { useCanvasEditorStore } from "./canvasStores";
import { canvasWorkQueryKey } from "./canvasWorkCache";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const sha = (char: string) => char.repeat(64);
const assets: CanvasAsset[] = [
  {
    id: "inter",
    name: "Inter",
    mimeType: "font/woff2",
    sizeBytes: 4,
    sha256: sha("a"),
    font: { family: "Inter", weight: "400", style: "normal" },
  },
  { id: "hero", name: "Hero", mimeType: "image/png", sizeBytes: 68, sha256: sha("b") },
];
const frame: DesignFrame = {
  id: "f1",
  title: "Pricing card",
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  revision: 1,
  style: "background:#fff",
  layers: {
    roots: ["title", "image"],
    nodes: [
      {
        id: "title",
        type: "element",
        tag: "h2",
        attributes: { style: "font-family:Inter" },
        children: ["text"],
      },
      { id: "text", type: "text", text: "Pro plan" },
      {
        id: "image",
        type: "element",
        tag: "img",
        attributes: { src: "synara-asset:hero", style: "width:40px;height:40px" },
        children: [],
      },
    ],
  },
};

function TurnCardStrip() {
  const context = useCanvasPreviewContext("work1", assets);
  return <CanvasFrameStrip frames={[frame]} context={context} />;
}

const preview = () => document.querySelector<HTMLElement>("[inert]")!.shadowRoot!;

function ComposerChip({ threadId }: { threadId: ThreadId }) {
  const card = useCanvasSelectionCard(threadId);
  return card ? <CanvasSelectionCard card={card} /> : null;
}

const serveAssets = () =>
  native.canvas.getAsset.mockImplementation(
    async ({ assetId }: { workId: string; assetId: string }) => {
      const asset = assets.find((item) => item.id === assetId)!;
      return {
        assetId,
        sha256: asset.sha256,
        mimeType: asset.mimeType,
        data: assetId === "hero" ? PNG : "d09GMg==",
      };
    },
  );

describe("canvas frame strip", () => {
  afterEach(() => {
    native.canvas.getAsset.mockReset();
    vi.useRealTimers();
  });

  it("shows three frames and a +N tile in the strip's style past four frames", async () => {
    const many = Array.from({ length: 6 }, (_, index) => ({
      ...frame,
      id: `f${index}`,
      title: `Longer localized frame title ${index}`,
      x: index * 400,
    }));
    const opened = vi.fn();
    const screen = await render(
      <div className="w-[300px]">
        <CanvasFrameStrip frames={many} onOpenFrame={opened} />
      </div>,
    );
    try {
      const strip = screen.container.firstElementChild!.firstElementChild as HTMLElement;
      const more = await vi.waitFor(() => {
        const found = strip.querySelector<HTMLButtonElement>("[data-canvas-strip-more]");
        expect(found).toBeTruthy();
        return found!;
      });
      expect(strip.querySelectorAll("button:not([data-canvas-strip-more])")).toHaveLength(3);
      expect(more.querySelector("span.rounded-sm")!.textContent).toBe("+3");
      expect(more.getAttribute("aria-label")).toBe("3 more frames");
      const thumb = strip.querySelector("button span.rounded-sm")!.getBoundingClientRect();
      const tile = more.querySelector("span.rounded-sm")!.getBoundingClientRect();
      const frameButton = strip.querySelector("button")!;
      expect(frameButton.getBoundingClientRect().width).toBeCloseTo(thumb.width, 1);
      expect(frameButton.getAttribute("aria-label")).toBe(many[0]!.title);
      expect(Math.round(tile.height)).toBe(Math.round(thumb.height));
      expect(tile.top).toBeCloseTo(thumb.top, 0);
      expect(tile.right).toBeLessThanOrEqual(strip.getBoundingClientRect().right);
      more.click();
      expect(opened).toHaveBeenCalledWith(many[3]);
    } finally {
      await screen.unmount();
    }
    const four = await render(
      <CanvasFrameStrip
        frames={Array.from({ length: 4 }, (_, index) => ({ ...frame, id: `g${index}` }))}
      />,
    );
    try {
      expect(document.querySelector("[data-canvas-strip-more]")).toBeNull();
    } finally {
      await four.unmount();
    }
  });

  it("draws a turn card's thumbnails with the work's fonts and images", async () => {
    serveAssets();
    const screen = await render(<TurnCardStrip />);
    try {
      await vi.waitFor(() =>
        expect(native.canvas.getAsset).toHaveBeenCalledWith({ workId: "work1", assetId: "inter" }),
      );
      const title = preview().querySelector("h2")!;
      expect(getComputedStyle(title).fontFamily).toMatch(/SynaraCanvas \d+/);
      await vi.waitFor(() =>
        expect(preview().querySelector("img")!.getAttribute("src")).toMatch(/^blob:/),
      );
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a font for every canvas showing it, and drops it after the last one closes", async () => {
    serveAssets();
    const fontAssets = [
      { ...assets[0]!, sha256: sha("a"), font: { ...assets[0]!.font!, family: "Shared font" } },
    ];
    const family = designFontMap(fontAssets).get("shared font")!;
    const registered = () =>
      [...document.fonts].filter((face) => face.family.replaceAll('"', "") === family).length;
    const show = () => renderHook(() => useCanvasFonts("fonts-work", fontAssets));
    const first = await show();
    await vi.waitFor(() => expect(registered()).toBe(1));
    const second = await show();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await first.unmount();
    vi.advanceTimersByTime(60_000);
    expect(registered()).toBe(1);
    await second.unmount();
    vi.advanceTimersByTime(60_000);
    expect(registered()).toBe(0);
  });

  it("does not register a font that finishes loading after its canvas closed", async () => {
    let finishRead!: (value: { sha256: string; data: string }) => void;
    native.canvas.getAsset.mockReturnValue(
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    );
    const fontAssets = [
      { ...assets[0]!, sha256: sha("e"), font: { ...assets[0]!.font!, family: "Late font" } },
    ];
    const family = designFontMap(fontAssets).get("late font")!;
    const hook = await renderHook(() => useCanvasFonts("fonts-work", fontAssets));
    expect(native.canvas.getAsset).toHaveBeenCalledOnce();
    await hook.unmount();
    finishRead({ sha256: sha("e"), data: "d09GMg==" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([...document.fonts].some((face) => face.family.replaceAll('"', "") === family)).toBe(
      false,
    );
  });

  it("draws the composer's selection chip with the work's fonts too", async () => {
    serveAssets();
    native.canvas.setChatSelection.mockResolvedValue(undefined);
    const threadId = "chat1" as ThreadId;
    const work = {
      id: "work1",
      title: "Work",
      version: 3,
      kind: "work",
      folderId: null,
      projectId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
      assets,
      chats: [],
      pages: [
        {
          id: "page1",
          title: "Page",
          viewport: { x: 0, y: 0, zoom: 1 },
          frames: [frame],
          comments: [],
        },
      ],
    } as unknown as CanvasWork;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(canvasWorkQueryKey("work1"), work);
    const release = useCanvasEditorStore.getState().showBeside(threadId, "work1");
    useCanvasEditorStore
      .getState()
      .setSelection("work1", "page1", [{ kind: "frame", frameId: "f1" }]);
    const screen = await render(
      <QueryClientProvider client={client}>
        <ComposerChip threadId={threadId} />
      </QueryClientProvider>,
    );
    let other: typeof screen | undefined;
    try {
      await vi.waitFor(() => expect(document.querySelector("[inert]")).toBeTruthy());
      expect(getComputedStyle(preview().querySelector("h2")!).fontFamily).toContain(
        "SynaraCanvas ",
      );
      const clear = { threadId, workId: "work1", pageId: "page1", items: [] };
      await vi.waitFor(() =>
        expect(native.canvas.setChatSelection).toHaveBeenCalledWith({
          ...clear,
          items: [{ frameId: "f1", layerId: null }],
        }),
      );
      other = await render(
        <QueryClientProvider client={client}>
          <ComposerChip threadId={threadId} />
        </QueryClientProvider>,
      );
      await screen.unmount();
      expect(native.canvas.setChatSelection).not.toHaveBeenCalledWith(clear);
      await other.unmount();
      await vi.waitFor(() => expect(native.canvas.setChatSelection).toHaveBeenCalledWith(clear));
    } finally {
      await other?.unmount();
      await screen.unmount();
      release();
      useCanvasEditorStore.getState().setSelection("work1", "page1", []);
    }
  });

  it("without the work's context the thumbnail still renders, its families as written", async () => {
    const screen = await render(<CanvasFrameStrip frames={[frame]} />);
    try {
      const title = preview().querySelector("h2")!;
      expect(title.textContent).toBe("Pro plan");
      expect(getComputedStyle(title).fontFamily).not.toContain("SynaraCanvas");
      expect(preview().querySelector("img")!.hasAttribute("src")).toBe(false);
    } finally {
      await screen.unmount();
    }
  });
});
