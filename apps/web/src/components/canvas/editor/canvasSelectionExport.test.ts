import type { DesignFrame } from "@synara/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasSelectionItem } from "../canvasStores";
import type { CanvasEditorApi } from "./CanvasEditorContext";
import { copySelectionAsPng } from "./canvasSelectionExport";

const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });

vi.mock("~/lib/canvasExport", () => ({ exportCanvasComposite: vi.fn(async () => png) }));
vi.mock("../canvasAssets", () => ({ loadCanvasAssets: vi.fn(async () => new Map()) }));

const frame = { id: "f", title: "Bento", x: 0, y: 0, width: 1600, height: 1290 } as DesignFrame;
const editor = {
  frame: () => frame,
  work: { id: "w", assets: [] },
} as unknown as CanvasEditorApi;
const selection: CanvasSelectionItem[] = [{ kind: "frame", frameId: "f" }];

class FakeClipboardItem {
  constructor(readonly items: Record<string, Promise<Blob>>) {}
}

class FakeFileReader extends EventTarget {
  result: string | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
      this.dispatchEvent(new Event("load"));
    });
  }
}

function stubPage(desktopBridge?: unknown) {
  const write = vi.fn(async (_items: FakeClipboardItem[]) => undefined);
  vi.stubGlobal("window", { devicePixelRatio: 2, desktopBridge });
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  vi.stubGlobal("FileReader", FakeFileReader);
  return write;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("copySelectionAsPng", () => {
  it("starts the browser clipboard write inside the shortcut's gesture, before the exporter loads", async () => {
    const write = stubPage();

    const copied = copySelectionAsPng(editor, selection);

    expect(write).toHaveBeenCalledTimes(1);
    await expect(copied).resolves.toBe(true);
    const [item] = write.mock.calls[0]![0];
    await expect(item!.items["image/png"]).resolves.toBe(png);
  });

  it("copies through the desktop clipboard, which needs neither focus nor a gesture", async () => {
    const writeImagePngDataUrl = vi.fn(async (_dataUrl: string) => true);
    const write = stubPage({ clipboard: { writeImagePngDataUrl } });

    await expect(copySelectionAsPng(editor, selection)).resolves.toBe(true);

    expect(writeImagePngDataUrl).toHaveBeenCalledWith("data:image/png;base64,iVBORw==");
    expect(write).not.toHaveBeenCalled();
  });
});
