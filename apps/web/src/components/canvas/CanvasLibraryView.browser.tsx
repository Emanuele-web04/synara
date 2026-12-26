import "../../index.css";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  canvas: {
    list: vi.fn(),
    libraryItems: vi.fn(),
    update: vi.fn(),
    duplicate: vi.fn(),
    create: vi.fn(),
    createFolder: vi.fn(),
  },
}));
const navigate = vi.hoisted(() => vi.fn());
const connection = vi.hoisted(() => ({
  supported: true,
  itemsSupported: false,
  capabilitiesKnown: true,
  negotiating: false,
  locked: false,
  disconnected: false,
}));
const handleNewChat = vi.hoisted(() => vi.fn());
vi.mock("../../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => native,
  readNativeApi: () => undefined,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("./useCanvasLibrary", () => ({
  useCanvasLibrary: () => connection,
}));
vi.mock("~/hooks/useHandleNewChat", () => ({ useHandleNewChat: () => ({ handleNewChat }) }));
vi.mock("../settings/BillingSettingsPanel", () => ({ useOpenSynaraPlan: () => vi.fn() }));
vi.mock("../RouteSurface", () => ({
  RouteSurface: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  RouteSurfaceHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
}));
vi.mock("../RouteInsetSurface", () => ({
  RouteInsetSurface: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("../hosts/ComputerPicker", () => ({ WorkspaceSurfaceComputerPicker: () => null }));

import {
  type CanvasFolder,
  type CanvasLibraryItemsInput,
  type CanvasListInput,
  type CanvasMediaItem,
  type CanvasResourceUpdateInput,
  type CanvasWorkSummary,
  ThreadId,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { toastManager } from "../ui/toast";
import CanvasLibraryView from "./CanvasLibraryView";
import { useCanvasActivityStore } from "./canvasStores";

const time = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString();
const work = (
  id: string,
  folderId: string | null,
  updated: number,
  archivedAt: string | null = null,
): CanvasWorkSummary => ({
  kind: "work",
  id,
  title: id.toUpperCase(),
  folderId,
  projectId: null,
  createdAt: time(1),
  updatedAt: time(updated),
  archivedAt,
  pageCount: 1,
  frameCount: 0,
  preview: null,
});
const folder = (
  id: string,
  folderId: string | null,
  archivedAt: string | null = null,
): CanvasFolder => ({
  version: 2,
  kind: "folder",
  id,
  title: `Folder ${id}`,
  folderId,
  createdAt: time(1),
  updatedAt: time(1),
  archivedAt,
});

let works: CanvasWorkSummary[] = [];
let folders: CanvasFolder[] = [];
function serveList() {
  native.canvas.list.mockImplementation(async (input: CanvasListInput) => {
    const archived = input.archived ?? false;
    const matches = works
      .filter(
        (item) =>
          (item.archivedAt !== null) === archived &&
          (input.folderId === undefined || item.folderId === input.folderId) &&
          (!input.search || item.title.toLowerCase().includes(input.search.toLowerCase())),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      works: matches,
      folders: folders.filter((item) => (item.archivedAt !== null) === archived),
      unavailableIds: [],
      total: matches.length,
    };
  });
  native.canvas.update.mockImplementation(async (input: CanvasResourceUpdateInput) => {
    works = works.map((item) =>
      item.id === input.id
        ? {
            ...item,
            ...(input.title ? { title: input.title } : {}),
            ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
            ...(input.archived !== undefined
              ? { archivedAt: input.archived ? time(20) : null }
              : {}),
          }
        : item,
    );
    return works.find((item) => item.id === input.id);
  });
}

async function mountLibrary(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  if (!client.getQueryData(["server", "config"])) client.setQueryData(["server", "config"], {});
  return render(
    <QueryClientProvider client={client}>
      <CanvasLibraryView />
    </QueryClientProvider>,
  );
}

const shownWorks = () =>
  [...document.querySelectorAll<HTMLElement>("[data-canvas-work]")].map(
    (item) => item.dataset.canvasWork,
  );
const shownFolders = () =>
  [...document.querySelectorAll<HTMLElement>("[data-canvas-folder]")].map(
    (item) => item.dataset.canvasFolder,
  );
const lastInput = () => native.canvas.list.mock.calls.at(-1)![0] as CanvasListInput;
const workMarker = (id: string) =>
  document.querySelector(`[data-canvas-work="${id}"] [data-canvas-page-activity="work"]`);
const agentOn = (workId: string, ended: boolean) =>
  useCanvasActivityStore.getState().record({
    type: "activity",
    workId,
    pageId: "any-page",
    frameIds: ended ? [] : ["f1"],
    threadId: "chat1" as never,
    expiresAt: new Date(Date.now() + (ended ? 0 : 40_000)).toISOString(),
    ...(ended ? { ended: true } : {}),
  });
const inset = (row: Element) =>
  (row.querySelector("svg")?.getBoundingClientRect().left ?? 0) - row.getBoundingClientRect().left;

const rightClick = (target: Element) => {
  const box = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + 20,
      clientY: box.top + 20,
    }),
  );
};

describe("canvas library", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(connection, { supported: true, itemsSupported: false, locked: false });
    navigate.mockReset();
    handleNewChat.mockReset();
    for (const mock of Object.values(native.canvas)) mock.mockReset();
    works = [
      work("loose", null, 5),
      work("filed", "outer", 9),
      work("deep", "inner", 3),
      work("old", null, 2, time(4)),
    ];
    folders = [folder("outer", null), folder("inner", "outer")];
    serveList();
  });
  afterEach(() => {
    document.body.innerHTML = "";
    useCanvasActivityStore.setState({ frames: {}, layers: {} });
  });

  it("shows Recent across folders, Files one folder at a time and Archive apart", async () => {
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed", "loose", "deep"]));
      expect(shownFolders()).toEqual([]);
      expect(lastInput()).not.toHaveProperty("folderId");

      await page.getByRole("radio", { name: "Files" }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["loose"]));
      expect(lastInput()).toMatchObject({ folderId: null, archived: false });
      expect(shownFolders()).toEqual(["outer"]);

      await page.getByRole("button", { name: "Folder outer", exact: true }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed"]));
      expect(shownFolders()).toEqual(["inner"]);
      await page.getByRole("button", { name: "Folder inner", exact: true }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["deep"]));
      const trail = page.getByRole("navigation");
      await expect
        .element(trail.getByRole("button", { name: "Folder inner", exact: true }))
        .toHaveAttribute("aria-current", "page");
      await trail.getByRole("button", { name: "Folder outer", exact: true }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed"]));

      await page.getByRole("radio", { name: "Archive" }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["old"]));
      expect(lastInput()).toMatchObject({ archived: true });
      expect(lastInput()).not.toHaveProperty("folderId");
    } finally {
      await screen.unmount();
    }
  });

  it("searches every folder and says when nothing matches", async () => {
    const screen = await mountLibrary();
    try {
      await page.getByRole("radio", { name: "Files" }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["loose"]));
      await page.getByRole("button", { name: "Search works" }).click();
      await userEvent.fill(page.getByRole("textbox", { name: "Search works" }), "dee");
      await vi.waitFor(() => expect(shownWorks()).toEqual(["deep"]));
      expect(lastInput()).toMatchObject({ search: "dee" });
      expect(lastInput()).not.toHaveProperty("folderId");
      await userEvent.fill(page.getByRole("textbox", { name: "Search works" }), "zzz");
      await expect.element(page.getByText("Nothing matches “zzz”")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("button", { name: "Search works" })).toBeVisible();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["loose"]));
    } finally {
      await screen.unmount();
    }
  });

  it("switches between grid and list and remembers the choice", async () => {
    const first = await mountLibrary();
    await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
    expect(document.querySelector("article[data-canvas-work]")).toBeTruthy();
    await page.getByRole("button", { name: "List" }).click();
    await vi.waitFor(() => expect(document.querySelector("li[data-canvas-work]")).toBeTruthy());
    await expect.element(page.getByRole("button", { name: "Grid" })).toBeVisible();
    await first.unmount();
    const second = await mountLibrary();
    try {
      await vi.waitFor(() => expect(document.querySelector("li[data-canvas-work]")).toBeTruthy());
      expect(document.querySelector("article[data-canvas-work]")).toBeNull();
    } finally {
      await second.unmount();
    }
  });

  it("moves a work with Move to and renames it in the shared rename dialog", async () => {
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Move to" }).click();
      await expect
        .element(page.getByRole("menuitem", { name: "Files" }))
        .toHaveAttribute("aria-disabled", "true");
      const outerRow = page.getByRole("menuitem", { name: "Folder outer" }).element();
      const innerRow = page.getByRole("menuitem", { name: "Folder inner" }).element();
      expect(outerRow.compareDocumentPosition(innerRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(inset(innerRow) - inset(outerRow)).toBeGreaterThanOrEqual(12);
      await page.getByRole("menuitem", { name: "Folder inner" }).click();
      await vi.waitFor(() =>
        expect(native.canvas.update).toHaveBeenCalledWith({ id: "loose", folderId: "inner" }),
      );

      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const field = page.getByRole("textbox", { name: "Rename canvas" });
      await userEvent.fill(field, "Landing");
      await page.getByRole("button", { name: "Save" }).click();
      await vi.waitFor(() =>
        expect(native.canvas.update).toHaveBeenLastCalledWith({ id: "loose", title: "Landing" }),
      );
      await vi.waitFor(() =>
        expect(document.querySelector('[data-canvas-work="loose"]')?.textContent).toContain(
          "Landing",
        ),
      );

      await page.getByRole("radio", { name: "Files" }).click();
      await page.getByRole("button", { name: "Actions for Folder outer" }).click();
      await page.getByRole("menuitem", { name: "Move to" }).click();
      await expect.element(page.getByRole("menuitem", { name: "Files" })).toBeVisible();
      expect(
        [...document.querySelectorAll('[role="menuitem"]')].some((item) =>
          item.textContent?.includes("Folder inner"),
        ),
      ).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("reports a failed action in the error toast, naming it, and keeps the list's line for loading", async () => {
    const add = vi.spyOn(toastManager, "add");
    const screen = await mountLibrary();
    const errors = () =>
      add.mock.calls
        .map(([options]) => options as { type?: string; title?: string; description?: string })
        .filter((options) => options.type === "error");
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      native.canvas.update.mockRejectedValueOnce(new Error("The folder is gone."));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Move to" }).click();
      await page.getByRole("menuitem", { name: "Folder outer" }).click();
      await vi.waitFor(() =>
        expect(errors().at(-1)).toMatchObject({
          title: "Could not move LOOSE",
          description: "The folder is gone.",
        }),
      );
      native.canvas.duplicate.mockRejectedValueOnce(new Error("Disk full."));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Duplicate" }).click();
      await vi.waitFor(() =>
        expect(errors().at(-1)).toMatchObject({ title: "Could not duplicate LOOSE" }),
      );
      native.canvas.update.mockRejectedValueOnce(new Error("Read only."));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await vi.waitFor(() =>
        expect(errors().at(-1)).toMatchObject({ title: "Could not archive LOOSE" }),
      );
      native.canvas.update.mockRejectedValueOnce(new Error("Name taken."));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await userEvent.fill(page.getByRole("textbox", { name: "Rename canvas" }), "Landing");
      await page.getByRole("button", { name: "Save" }).click();
      await vi.waitFor(() =>
        expect(errors().at(-1)).toMatchObject({
          title: "Could not rename LOOSE",
          description: "Name taken.",
        }),
      );
      await expect.element(page.getByRole("textbox", { name: "Rename canvas" })).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(errors()).toHaveLength(4);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the list's failure line, whose Retry reloads the list", async () => {
    native.canvas.list.mockRejectedValueOnce(new Error("offline"));
    const screen = await mountLibrary();
    try {
      const line = page.getByRole("alert");
      await expect.element(line).toHaveTextContent("Could not load this canvas.");
      await line.getByRole("button", { name: "Retry" }).click();
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });

  it("marks a work an agent is working on, in the grid and in the list", async () => {
    const screen = await mountLibrary();
    const marker = workMarker;
    const agent = (ended = false) => agentOn("loose", ended);
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      expect(document.querySelector("[data-canvas-page-activity]")).toBeNull();
      agent();
      await vi.waitFor(() => expect(marker("loose")).toBeTruthy());
      expect(marker("loose")!.getAttribute("aria-label")).toBe(
        "An agent is working on this canvas",
      );
      expect(marker("loose")!.previousElementSibling?.textContent).toBe("LOOSE");
      expect(marker("filed")).toBeNull();
      expect(marker("deep")).toBeNull();

      await page.getByRole("button", { name: "List" }).click();
      await vi.waitFor(() => expect(document.querySelector("li[data-canvas-work]")).toBeTruthy());
      await vi.waitFor(() => expect(marker("loose")).toBeTruthy());
      expect(marker("filed")).toBeNull();

      agent(true);
      await vi.waitFor(() => expect(marker("loose")).toBeNull());
    } finally {
      await screen.unmount();
    }
  });

  it("shows placeholders on the first load and keeps the works shown while a search loads", async () => {
    const serve = native.canvas.list.getMockImplementation()!;
    let release!: () => void;
    native.canvas.list.mockImplementationOnce(
      (input: CanvasListInput) => new Promise((resolve) => (release = () => resolve(serve(input)))),
    );
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() =>
        expect(document.querySelector("[data-canvas-library-loading]")).toBeTruthy(),
      );
      expect(
        document.querySelectorAll("[data-canvas-library-loading] [data-slot=skeleton]").length,
      ).toBeGreaterThan(0);
      expect(shownWorks()).toEqual([]);
      expect(document.querySelector('[role="status"] h2')).toBeNull();
      release();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed", "loose", "deep"]));
      expect(document.querySelector("[data-canvas-library-loading]")).toBeNull();
      native.canvas.list.mockImplementationOnce(
        (input: CanvasListInput) =>
          new Promise((resolve) => (release = () => resolve(serve(input)))),
      );
      await page.getByRole("button", { name: "Search works" }).click();
      await userEvent.fill(page.getByRole("textbox", { name: "Search works" }), "dee");
      await vi.waitFor(() => expect(lastInput()).toMatchObject({ search: "dee" }));
      expect(shownWorks()).toEqual(["filed", "loose", "deep"]);
      expect(document.querySelector("[data-canvas-library-loading]")).toBeNull();
      release();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["deep"]));
    } finally {
      await screen.unmount();
    }
  });

  it("archives a work with the app's Undo toast, and Undo restores it", async () => {
    const add = vi.spyOn(toastManager, "add");
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await vi.waitFor(() =>
        expect(native.canvas.update).toHaveBeenCalledWith({ id: "loose", archived: true }),
      );
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed", "deep"]));
      const toast = add.mock.calls
        .map(
          ([options]) =>
            options as {
              data?: { archiveUndo?: { message?: string; onUndo: () => Promise<boolean> } };
            },
        )
        .find((options) => options.data?.archiveUndo)!;
      expect(toast.data!.archiveUndo!.message).toBe("Canvas archived");
      await expect(toast.data!.archiveUndo!.onUndo()).resolves.toBe(true);
      expect(native.canvas.update).toHaveBeenLastCalledWith({ id: "loose", archived: false });
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed", "loose", "deep"]));
      add.mockClear();
      await page.getByRole("radio", { name: "Archive" }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["old"]));
      await page.getByRole("button", { name: "Actions for OLD" }).click();
      await page.getByRole("menuitem", { name: "Restore" }).click();
      await vi.waitFor(() =>
        expect(native.canvas.update).toHaveBeenLastCalledWith({ id: "old", archived: false }),
      );
      expect(add.mock.calls.some(([options]) => "data" in (options as object))).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("opens a work from anywhere on its card, its menu staying a menu", async () => {
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      const title = page.getByRole("heading", { name: "LOOSE" });
      const box = title.element().getBoundingClientRect();
      expect(
        document
          .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          ?.closest("button")
          ?.getAttribute("aria-label"),
      ).toBe("Open LOOSE");
      await title.click({ force: true });
      expect(navigate).toHaveBeenCalledWith({
        to: "/canvas/$workId",
        params: { workId: "loose" },
        search: { page: undefined, chat: undefined },
      });
      navigate.mockReset();
      await page.getByRole("button", { name: "Actions for LOOSE" }).click();
      await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("opens a card's, a row's or a folder's menu on right-click, as its … button does", async () => {
    const screen = await mountLibrary();
    try {
      await vi.waitFor(() => expect(shownWorks()).toHaveLength(3));
      await userEvent.hover(page.getByRole("button", { name: "Actions for LOOSE" }));
      await vi.waitFor(() =>
        expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
          "Actions for LOOSE",
        ),
      );
      await userEvent.unhover(page.getByRole("button", { name: "Actions for LOOSE" }));
      rightClick(document.querySelector('[data-canvas-work="loose"]')!);
      await expect.element(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await expect
        .element(page.getByRole("textbox", { name: "Rename canvas" }))
        .toHaveValue("LOOSE");
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      expect(navigate).not.toHaveBeenCalled();

      await page.getByRole("radio", { name: "Files" }).click();
      await vi.waitFor(() => expect(shownFolders()).toEqual(["outer"]));
      rightClick(document.querySelector('[data-canvas-folder="outer"]')!);
      await page.getByRole("menuitem", { name: "Open" }).click();
      await vi.waitFor(() => expect(shownWorks()).toEqual(["filed"]));

      await page.getByRole("button", { name: "List" }).click();
      await vi.waitFor(() => expect(document.querySelector("li[data-canvas-work]")).toBeTruthy());
      rightClick(document.querySelector('li[data-canvas-work="filed"]')!);
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await vi.waitFor(() =>
        expect(native.canvas.update).toHaveBeenCalledWith({ id: "filed", archived: true }),
      );
    } finally {
      await screen.unmount();
    }
  });

  describe("with chat media", () => {
    const threadId = ThreadId.makeUnsafe("chat-media");
    const source = { threadId, threadTitle: "Launch chat" };
    const artifactId = "a".repeat(32);
    const media: CanvasMediaItem[] = [
      {
        ...source,
        kind: "artifact",
        id: artifactId,
        updatedAt: time(8),
        visual: {
          visualId: `vis_${"1".repeat(32)}`,
          format: "website",
          artifactId,
          title: "Landing",
          height: 320,
          byteLength: 10,
          sha256: "b".repeat(64),
        },
      },
      { ...source, kind: "image", id: "hero", title: "hero.png", updatedAt: time(7) },
      { ...source, kind: "image", id: "logo", title: "logo.png", updatedAt: time(4) },
      { ...source, kind: "pdf", id: "brief", title: "brief.pdf", updatedAt: time(3) },
    ];
    const shownEntries = () =>
      [...document.querySelectorAll<HTMLElement>("[data-canvas-work], [data-canvas-media]")].map(
        (item) => item.dataset.canvasWork ?? item.dataset.canvasMedia,
      );
    const lastItemsInput = () =>
      native.canvas.libraryItems.mock.calls.at(-1)![0] as CanvasLibraryItemsInput;

    beforeEach(() => {
      connection.itemsSupported = true;
      useRightDockStore.setState(useRightDockStore.getInitialState(), true);
      native.canvas.libraryItems.mockImplementation(async (input: CanvasLibraryItemsInput) => {
        const designs = input.kind ? [] : works.filter((item) => item.archivedAt === null);
        const items = [
          ...designs,
          ...media.filter((item) => !input.kind || item.kind === input.kind),
        ]
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(input.offset, (input.offset ?? 0) + input.limit!);
        return { items, total: items.length, unavailableIds: [] };
      });
    });
    afterEach(() => {
      useRightDockStore.setState(useRightDockStore.getInitialState(), true);
      useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
      vi.restoreAllMocks();
    });

    it("drops managed entries immediately when ownership changes, even during a refetch", async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const ownerScope = "b".repeat(64);
      client.setQueryData(["server", "config"], { artifacts: { ownerScope } });
      const item = media[0]!;
      if (item.kind !== "artifact") throw new Error("Missing fixture");
      native.canvas.libraryItems.mockResolvedValueOnce({
        items: [
          {
            ...item,
            visual: { ...item.visual, format: "artifact", artifactOwnerScope: ownerScope },
          },
        ],
        total: 1,
        unavailableIds: [],
      });
      await mountLibrary(client);
      await vi.waitFor(() => expect(shownEntries()).toContain(artifactId));
      native.canvas.libraryItems.mockImplementationOnce(() => new Promise(() => {}));
      client.setQueryData(["server", "config"], { artifacts: { ownerScope: "c".repeat(64) } });
      await vi.waitFor(() => expect(shownEntries()).not.toContain(artifactId));
      expect(native.canvas.libraryItems).toHaveBeenCalledTimes(2);
      client.clear();
    });

    it("opens on every type by date and filters to one, keeping the choice", async () => {
      const first = await mountLibrary();
      await vi.waitFor(() =>
        expect(shownEntries()).toEqual([
          "filed",
          artifactId,
          "hero",
          "loose",
          "logo",
          "deep",
          "brief",
        ]),
      );
      expect(document.querySelector('[data-canvas-media="hero"]')?.textContent).toContain(
        "Image · Launch chat",
      );

      await page.getByRole("radio", { name: "Images" }).click();
      await vi.waitFor(() => expect(shownEntries()).toEqual(["hero", "logo"]));
      expect(lastItemsInput().kind).toBe("image");
      expect(page.getByRole("radio", { name: "Archive" }).query()).toBeNull();
      await first.unmount();

      await mountLibrary();
      await vi.waitFor(() => expect(shownEntries()).toEqual(["hero", "logo"]));
    });

    it("keeps Recent, Files and Archive under Designs", async () => {
      await mountLibrary();
      await page.getByRole("radio", { name: "Designs" }).click();
      await page.getByRole("radio", { name: "Files" }).click();
      await vi.waitFor(() => expect(shownFolders()).toEqual(["outer"]));
      expect(shownEntries()).toEqual(["loose"]);
      await page.getByRole("radio", { name: "All", exact: true }).click();
      await vi.waitFor(() => expect(shownEntries()).toContain("brief"));
      expect(shownFolders()).toEqual([]);
    });

    it("opens an artifact beside its chat, and images and PDFs in place", async () => {
      await mountLibrary();
      await page.getByRole("button", { name: "Open hero.png" }).click();
      await expect.element(page.getByRole("dialog")).toHaveTextContent("hero.png");
      await userEvent.keyboard("{ArrowRight}");
      await expect.element(page.getByRole("dialog")).toHaveTextContent("logo.png");
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await page.getByRole("button", { name: "Open brief.pdf" }).click();
      await expect.element(page.getByRole("dialog", { name: "Open brief.pdf" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(navigate).not.toHaveBeenCalled();

      await page.getByRole("button", { name: "Open Landing" }).click();
      expect(navigate).toHaveBeenCalledWith({ to: "/$threadId", params: { threadId } });
      expect(selectRightDockState(threadId)(useRightDockStore.getState()).panes[0]).toMatchObject({
        kind: "artifact",
        artifactId,
      });
    });

    it("offers the source chat from the menu and names an empty type", async () => {
      await mountLibrary();
      await vi.waitFor(() => expect(shownEntries()).toContain("brief"));
      rightClick(document.querySelector('[data-canvas-media="brief"]')!);
      await page.getByRole("menuitem", { name: "Open chat" }).click();
      expect(navigate).toHaveBeenCalledWith({ to: "/$threadId", params: { threadId } });

      native.canvas.libraryItems.mockResolvedValue({ items: [], total: 0, unavailableIds: [] });
      await page.getByRole("radio", { name: "PDFs" }).click();
      await expect.element(page.getByText("No PDFs yet")).toBeVisible();
    });

    it("starts a chat with the request typed in from a tile, and a design from its own", async () => {
      const draftThread = ThreadId.makeUnsafe("new-chat");
      handleNewChat.mockResolvedValue({ ok: true, threadId: draftThread });
      const add = vi.spyOn(toastManager, "add");
      await mountLibrary();
      const tiles = page.getByRole("region", { name: "Make something new" });
      expect(
        [...tiles.element().querySelectorAll("button")].map((tile) => tile.textContent),
      ).toEqual(["Design", "Artifact"]);
      await tiles.getByRole("button", { name: "Artifact" }).click();
      expect(handleNewChat).toHaveBeenCalledWith({ fresh: true });
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().draftsByThreadId[draftThread]?.prompt).toBe(
          "Make an artifact: ",
        ),
      );

      handleNewChat.mockResolvedValue({ ok: false, error: "No home folder" });
      await tiles.getByRole("button", { name: "Artifact" }).click();
      await vi.waitFor(() =>
        expect(add).toHaveBeenCalledWith(
          expect.objectContaining({ type: "error", description: "No home folder" }),
        ),
      );

      handleNewChat.mockClear();
      await page.getByRole("button", { name: "Design", exact: true }).click();
      await expect.element(page.getByRole("dialog", { name: "New canvas" })).toBeVisible();
      expect(handleNewChat).not.toHaveBeenCalled();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    });

    it("offers on each tab only what can be made there", async () => {
      handleNewChat.mockResolvedValue({ ok: false, error: "No home folder" });
      await mountLibrary();
      await page.getByRole("radio", { name: "Artifacts" }).click();
      await page.getByRole("button", { name: "New artifact" }).click();
      expect(handleNewChat).toHaveBeenCalledWith({ fresh: true });

      const newButtons = page.getByRole("button", { name: /^(New |Make something new)/ });
      await page.getByRole("radio", { name: "Images" }).click();
      await expect.element(newButtons).not.toBeInTheDocument();
      await page.getByRole("radio", { name: "PDFs" }).click();
      await expect.element(newButtons).not.toBeInTheDocument();
    });

    it("keeps chat media open without Alto and locks only Designs", async () => {
      Object.assign(connection, { supported: false, locked: true });
      works = [];
      await mountLibrary();
      await vi.waitFor(() => expect(shownEntries()).toEqual([artifactId, "hero", "logo", "brief"]));
      expect(document.querySelector("[data-canvas-pro-locked]")).toBeNull();

      await page.getByRole("button", { name: "Design", exact: true }).click();
      await vi.waitFor(() =>
        expect(document.querySelector("[data-canvas-pro-locked]")).toBeTruthy(),
      );
      expect(shownEntries()).toEqual([]);
      expect(page.getByRole("radio", { name: "Archive" }).query()).toBeNull();
      expect(native.canvas.list).not.toHaveBeenCalled();

      await page.getByRole("radio", { name: "PDFs" }).click();
      await vi.waitFor(() => expect(shownEntries()).toEqual(["brief"]));
    });
  });
});
