import type { NativeApi } from "@synara/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { readNativeApi } from "~/nativeApi";

import { showExternalFolderMenu } from "./externalFolderMenu";

vi.mock("~/nativeApi", () => ({ readNativeApi: vi.fn() }));
vi.mock("~/hooks/useCopyToClipboard", () => ({ copyTextToClipboard: vi.fn() }));
vi.mock("~/i18n", () => ({
  t: (key: string, options?: { value0?: string }) =>
    options?.value0 ? `Open in ${options.value0}` : key,
}));

const readNativeApiMock = vi.mocked(readNativeApi);
const copyTextToClipboardMock = vi.mocked(copyTextToClipboard);

function installApi() {
  const show = vi.fn();
  const openInEditor = vi.fn(async () => undefined);
  const api = {
    server: {
      getConfig: vi.fn(async () => ({ availableEditors: ["cursor", "vscodium"] })),
    },
    contextMenu: { show },
    shell: { openInEditor },
  } as unknown as NativeApi;
  readNativeApiMock.mockReturnValue(api);
  return { show, openInEditor };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("showExternalFolderMenu", () => {
  it("asks before opening an editor and opens the chosen one", async () => {
    const { show, openInEditor } = installApi();
    show.mockResolvedValue("editor:vscodium");

    await showExternalFolderMenu({ path: "/tmp/folder", position: { x: 10, y: 20 } });

    expect(show).toHaveBeenCalledOnce();
    const items = show.mock.calls[0]?.[0] as ReadonlyArray<{ id: string }>;
    expect(items.some((item) => item.id === "copy-path")).toBe(true);
    expect(items.some((item) => item.id === "open-in-editor")).toBe(true);
    expect(openInEditor).toHaveBeenCalledWith("/tmp/folder", "vscodium");
  });

  it("opens nothing when the menu is dismissed", async () => {
    const { show, openInEditor } = installApi();
    show.mockResolvedValue(null);

    await showExternalFolderMenu({ path: "/tmp/folder" });

    expect(openInEditor).not.toHaveBeenCalled();
  });

  it("copies the folder path instead of opening an editor", async () => {
    const { show, openInEditor } = installApi();
    show.mockResolvedValue("copy-path");

    await showExternalFolderMenu({ path: "/tmp/folder" });

    expect(copyTextToClipboardMock).toHaveBeenCalledWith("/tmp/folder");
    expect(openInEditor).not.toHaveBeenCalled();
  });
});
