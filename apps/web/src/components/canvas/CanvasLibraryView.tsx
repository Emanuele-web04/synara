import type {
  CanvasAttachmentItem,
  CanvasFolder,
  CanvasLibraryItem,
  CanvasLibraryItemsInput,
  CanvasListInput,
  CanvasMediaItem,
  CanvasMediaKind,
  CanvasResourceUpdateInput,
  CanvasWorkSummary,
  ProjectId,
} from "@synara/contracts";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { createClientPointMenuAnchor } from "~/lib/clientPointMenuAnchor";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { executionStorage } from "~/lib/hosts/executionStorage";
import {
  CanvasIcon,
  FolderIcon,
  GridViewIcon,
  ListViewIcon,
  MoreHorizontalIcon,
  PlusSignIcon,
  SearchIcon,
} from "~/lib/icons";
import { cn, randomUUID } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { CanvasAgentIndicator } from "./editor/CanvasAgentActivity";
import { CanvasFramePreview } from "./editor/CanvasFramePreview";
import {
  artifactVisibleToOwner,
  libraryArtifactKey,
  openArtifactPane,
} from "../artifacts/artifactPane";
import { buildExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { ExpandedImageOverlay } from "../chat/ExpandedImageOverlay";
import { useExpandedImagePreview } from "../chat/useExpandedImagePreview";
import { RenameDialog } from "../RenameDialog";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "../RouteSurface";
import { SegmentedPicker } from "../SegmentedPicker";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "../chat/ComposerPickerMenuPopup";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import {
  Menu,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SearchInput } from "../ui/search-input";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { CanvasResourceDialog, type CanvasResourceFields } from "./CanvasResourceDialog";
import { showCanvasArchiveUndo } from "./canvasPane";
import { useActiveAgentPages } from "./canvasStores";
import { canvasQueryKey } from "./canvasWorkCache";
import { useCanvasLibrary } from "./useCanvasLibrary";
import { useCanvasPreviewContext } from "./canvasAssets";
import { canvasFolderRowIndent, canvasFolderTree } from "./canvasFolderTree";
import { CanvasCreateMenu, CanvasCreateTiles, NewArtifactButton } from "./CanvasCreate";
import { CANVAS_SURFACE_CLASS_NAME } from "./CanvasFrameStrip";
import { CanvasProLockedState } from "./CanvasProLocked";
import {
  LibraryGridCard,
  LibraryListRow,
  LibraryUpdatedAt,
  type LibrarySheet,
  type LibraryView,
} from "./CanvasLibraryCard";
import {
  attachmentUrl,
  CanvasMediaPreview,
  CanvasPdfDialog,
  mediaSheet,
  mediaTitle,
} from "./CanvasMediaPreview";

const PAGE_SIZE = 50;
const GRID_CLASS_NAME = "grid grid-cols-[repeat(auto-fill,minmax(256px,1fr))] gap-x-6 gap-y-9";
const VIEW_KEY = "synara:canvas-library-view";
const TYPE_KEY = "synara:canvas-library-type";
type Section = "recent" | "files" | "archive";
type LibraryType = "all" | "designs" | CanvasMediaKind;
type Resource = CanvasWorkSummary | CanvasFolder;
type LibraryEntry = Resource | CanvasMediaItem;

const isResource = (entry: LibraryEntry): entry is Resource =>
  entry.kind === "work" || entry.kind === "folder";
const entryKey = (entry: LibraryEntry) =>
  isResource(entry) ? entry.id : `${entry.threadId}:${entry.id}`;

const TYPE_LABELS = {
  all: "workspace:canvasTypeAll",
  designs: "workspace:canvasTypeDesigns",
  artifact: "workspace:canvasTypeArtifacts",
  image: "workspace:canvasTypeImages",
  pdf: "workspace:canvasTypePdfs",
} as const satisfies Record<LibraryType, string>;
const LIBRARY_TYPES = Object.keys(TYPE_LABELS) as LibraryType[];
const ITEM_LABELS = {
  work: "workspace:canvasItemDesign",
  artifact: "workspace:canvasItemArtifact",
  image: "workspace:canvasItemImage",
  pdf: "workspace:canvasItemPdf",
} as const satisfies Record<CanvasLibraryItem["kind"], string>;
const EMPTY_LABELS = {
  all: ["workspace:canvasEmpty", "workspace:canvasAllEmptyHint"],
  artifact: ["workspace:canvasArtifactsEmpty", "workspace:canvasArtifactsEmptyHint"],
  image: ["workspace:canvasImagesEmpty", "workspace:canvasImagesEmptyHint"],
  pdf: ["workspace:canvasPdfsEmpty", "workspace:canvasPdfsEmptyHint"],
} as const satisfies Record<Exclude<LibraryType, "designs">, readonly [string, string]>;

function readChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  try {
    const saved = executionStorage.getItem(key);
    return choices.find((choice) => choice === saved) ?? fallback;
  } catch {
    return fallback;
  }
}

function saveChoice(key: string, value: string) {
  try {
    executionStorage.setItem(key, value);
  } catch {}
}

function CanvasPreview({ work, view }: { work: CanvasWorkSummary; view: LibraryView }) {
  const context = useCanvasPreviewContext(work.id, work.previewAssets);
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = container.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const preview = work.preview;
  return (
    <div ref={container} className="relative size-full overflow-hidden" aria-hidden="true">
      {preview && width > 0 ? (
        <div
          className="absolute start-0 top-0 origin-top-left"
          style={{ transform: `scale(${width / preview.width})` }}
        >
          <CanvasFramePreview frame={preview} context={context} />
        </div>
      ) : (
        <div className="grid size-full place-items-center">
          <CanvasIcon
            className={cn(
              "text-[var(--color-text-foreground-tertiary)]",
              view === "grid" ? "size-7" : "size-5",
            )}
          />
        </div>
      )}
    </div>
  );
}

const workSheet = ({ preview }: CanvasWorkSummary): LibrarySheet =>
  preview && preview.width >= preview.height ? "wide" : "page";

function WorkAgentIndicator({ workId }: { workId: string }) {
  return <CanvasAgentIndicator active={useActiveAgentPages(workId).size > 0} scope="work" />;
}

function CanvasLibrarySkeleton({ view, label }: { view: LibraryView; label: string }) {
  const placeholders = ["1", "2", "3", "4", "5", "6"];
  return (
    <div role="status" aria-label={label} data-canvas-library-loading="">
      {view === "grid" ? (
        <div className={GRID_CLASS_NAME}>
          {placeholders.map((key) => (
            <div key={key}>
              <Skeleton className="aspect-[16/9] w-full rounded-2xl" />
              <div className="mt-3 flex flex-col gap-2 ps-2.5">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-2.5 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="-mx-2 flex flex-col">
          {placeholders.map((key) => (
            <div key={key} className="flex items-center gap-4 p-2">
              <Skeleton className="aspect-[256/168] w-24 shrink-0 rounded-md" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className="h-3 w-1/3" />
                <Skeleton className="h-2.5 w-1/5" />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type DialogState = { kind: "work" | "folder"; id: string };

const refreshList = (client: QueryClient) =>
  client.invalidateQueries({
    queryKey: canvasQueryKey,
    predicate: (query) => query.queryKey[1] !== "work",
  });

function descendantsOf(folderId: string, folders: readonly CanvasFolder[]) {
  const found = new Set([folderId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const folder of folders)
      if (folder.folderId && found.has(folder.folderId) && !found.has(folder.id)) {
        found.add(folder.id);
        grew = true;
      }
  }
  return found;
}

const reportFailure = (failedTitle: string, cause: unknown) =>
  toastManager.add({
    type: "error",
    title: failedTitle,
    description: cause instanceof Error ? cause.message : undefined,
  });

export default function CanvasLibraryView({
  initialType,
}: {
  initialType?: LibraryType | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const connection = useCanvasLibrary();
  const { data: config } = useQuery(serverConfigQueryOptions());
  const ownerScope = config?.artifacts?.ownerScope;
  const projects = useStore((state) => state.projects).filter((project) => project.kind !== "chat");
  const [savedType, setSavedType] = useState(
    () => initialType ?? readChoice(TYPE_KEY, LIBRARY_TYPES, "all"),
  );
  const designsOnly = connection.capabilitiesKnown && !connection.itemsSupported;
  const type: LibraryType = designsOnly ? "designs" : savedType;
  const designs = type === "designs";
  const locked = designs && connection.locked;
  const ready = designs ? connection.supported : connection.itemsSupported;
  const waiting = designs ? connection.negotiating : !connection.capabilitiesKnown;
  const [pdf, setPdf] = useState<CanvasAttachmentItem | null>(null);
  const { expandedImage, setExpandedImage, closeExpandedImage, navigateExpandedImage } =
    useExpandedImagePreview();
  const [section, setSection] = useState<Section>("recent");
  const [view, setView] = useState(() =>
    readChoice<LibraryView>(VIEW_KEY, ["grid", "list"], "grid"),
  );
  const [folderId, setFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [renaming, setRenaming] = useState<Resource | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    entry: LibraryEntry;
    position: { x: number; y: number };
  } | null>(null);
  const contextAnchor = useMemo(
    () => (contextMenu ? createClientPointMenuAnchor(contextMenu.position) : null),
    [contextMenu],
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 180);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    saveChoice(VIEW_KEY, view);
  }, [view]);
  const archived = designs && section === "archive";
  const searching = debouncedSearch !== "";
  // Other types still need the folders for the Move to menu and the New canvas dialog.
  const input: CanvasListInput = designs
    ? {
        archived,
        search: debouncedSearch,
        offset,
        limit: PAGE_SIZE,
        ...(section === "files" && !searching ? { folderId } : {}),
        ...(section === "archive" && folderId ? { folderId } : {}),
      }
    : { archived: false, limit: 1 };
  const query = useQuery({
    queryKey: [...canvasQueryKey, "list", input],
    queryFn: () => ensureNativeApi().canvas.list(input),
    enabled: connection.supported,
    placeholderData: keepPreviousData,
  });
  const itemsInput: CanvasLibraryItemsInput = {
    ...(type === "all" || type === "designs" ? {} : { kind: type }),
    search: debouncedSearch,
    offset,
    limit: PAGE_SIZE,
  };
  const itemsQuery = useQuery({
    queryKey: [...canvasQueryKey, "items", ownerScope ?? null, itemsInput],
    queryFn: () => ensureNativeApi().canvas.libraryItems(itemsInput),
    enabled: config !== undefined && connection.itemsSupported && !designs,
    placeholderData: (data, previous) =>
      previous?.queryKey[2] === (ownerScope ?? null) ? data : undefined,
    gcTime: 0,
  });
  const shown = designs ? query : itemsQuery;
  const firstLoad = ready && shown.data === undefined && !shown.isError;
  const folders = query.data?.folders ?? [];
  const items: readonly CanvasLibraryItem[] =
    (designs
      ? query.data?.works
      : itemsQuery.data?.items?.filter(
          (item) => item.kind !== "artifact" || artifactVisibleToOwner(item.visual, ownerScope),
        )) ?? [];
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const trail: CanvasFolder[] = [];
  const inTrail = new Set<CanvasFolder>();
  for (let at = folderId ? folderById.get(folderId) : undefined; at; ) {
    if (inTrail.has(at)) break;
    inTrail.add(at);
    trail.unshift(at);
    at = at.folderId ? folderById.get(at.folderId) : undefined;
  }
  const shownFolders =
    !designs || section === "recent" || searching
      ? []
      : folders.filter((folder) => folder.folderId === folderId || (archived && folderId === null));
  const writable = !archived && connection.supported && !connection.disconnected;

  const goTo = (next: Section | null, folder: string | null = null) => {
    if (next) setSection(next);
    setFolderId(folder);
    setOffset(0);
  };
  const chooseType = (next: LibraryType) => {
    setSavedType(next);
    saveChoice(TYPE_KEY, next);
    setOffset(0);
  };
  const openChat = (item: CanvasMediaItem) =>
    void navigate({ to: "/$threadId", params: { threadId: item.threadId } });
  const open = (entry: LibraryEntry) => {
    switch (entry.kind) {
      case "folder":
        return goTo(null, entry.id);
      case "work":
        return void navigate({
          to: "/canvas/$workId",
          params: { workId: entry.id },
          search: { page: undefined, chat: undefined },
        });
      case "artifact":
        if (!artifactVisibleToOwner(entry.visual, ownerScope)) return;
        client.setQueryData(libraryArtifactKey(entry.threadId, entry.id, ownerScope), entry.visual);
        openArtifactPane(entry.threadId, entry.id);
        return openChat(entry);
      case "pdf":
        return setPdf(entry);
      case "image": {
        const images = items.flatMap((item) =>
          item.kind === "image"
            ? [{ id: item.id, name: item.title, previewUrl: attachmentUrl(item) }]
            : [],
        );
        return setExpandedImage(buildExpandedImagePreview(images, entry.id));
      }
    }
  };
  const action = async (failedTitle: string, run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      await refreshList(client);
    } catch (cause) {
      reportFailure(failedTitle, cause);
    }
    // No `finally` here: React Compiler cannot lower it.
    setBusy(false);
  };
  const update = (
    resource: Resource,
    failedTitle: string,
    fields: Omit<CanvasResourceUpdateInput, "id">,
  ) =>
    void action(failedTitle, () => ensureNativeApi().canvas.update({ ...fields, id: resource.id }));
  const archive = (resource: Resource) =>
    void action(t("workspace:canvasArchiveFailed", { title: resource.title }), async () => {
      await ensureNativeApi().canvas.update({ id: resource.id, archived: true });
      showCanvasArchiveUndo(client, {
        id: resource.id,
        message: t(
          resource.kind === "folder"
            ? "workspace:canvasFolderArchivedToast"
            : "workspace:canvasArchivedToast",
        ),
        failedTitle: t("workspace:canvasOperationFailed"),
      });
    });

  type MenuAnchor = ReturnType<typeof createClientPointMenuAnchor>;
  const entryMenu = (entry: LibraryEntry, anchor?: MenuAnchor) =>
    isResource(entry)
      ? resourceMenu(entry, anchor)
      : menuFrame(
          mediaTitle(entry),
          <>
            <MenuItem onClick={() => open(entry)}>{t("workspace:canvasOpen")}</MenuItem>
            <MenuItem onClick={() => openChat(entry)}>{t("common:openChat")}</MenuItem>
          </>,
          anchor,
        );
  const menuFrame = (title: string, children: ReactNode, anchor?: MenuAnchor) => {
    const label = t("workspace:canvasActions", { title });
    return (
      <Menu
        {...(anchor
          ? { open: true, onOpenChange: (next: boolean) => !next && setContextMenu(null) }
          : {})}
      >
        {anchor ? null : (
          <MenuTrigger
            render={
              <IconButton label={label} tooltip={label} className="shrink-0">
                <MoreHorizontalIcon />
              </IconButton>
            }
          />
        )}
        <ComposerPickerMenuPopup
          {...(anchor ? { anchor, align: "start", side: "bottom", sideOffset: 0 } : {})}
        >
          {children}
        </ComposerPickerMenuPopup>
      </Menu>
    );
  };
  const resourceMenu = (resource: Resource, anchor?: MenuAnchor) => {
    const moveFailed = t("workspace:canvasMoveFailed", { title: resource.title });
    const blockedByFolder = archived && !resource.archivedAt;
    const blocked = resource.kind === "folder" ? descendantsOf(resource.id, folders) : new Set();
    const destinations = canvasFolderTree(
      folders.filter((folder) => !folder.archivedAt && !blocked.has(folder.id)),
    );
    return menuFrame(
      resource.title,
      <>
        <MenuItem onClick={() => open(resource)}>{t("workspace:canvasOpen")}</MenuItem>
        {!archived && (
          <MenuItem
            disabled={busy}
            onClick={() => {
              setRenaming(resource);
              setRenameOpen(true);
            }}
          >
            {t("workspace:canvasMenuRename")}
          </MenuItem>
        )}
        {resource.kind === "work" && (
          <MenuItem
            disabled={busy}
            onClick={() =>
              void action(t("workspace:canvasDuplicateFailed", { title: resource.title }), () =>
                ensureNativeApi().canvas.duplicate({
                  workId: resource.id,
                  id: randomUUID(),
                  title: `${resource.title.slice(0, 105)} ${t("workspace:canvasCopySuffix")}`,
                }),
              )
            }
          >
            {t("workspace:canvasDuplicate")}
          </MenuItem>
        )}
        {!archived && (
          <MenuSub>
            <MenuSubTrigger disabled={busy}>{t("workspace:canvasMoveTo")}</MenuSubTrigger>
            <ComposerPickerMenuSubPopup>
              <MenuItem
                disabled={resource.folderId === null}
                onClick={() => update(resource, moveFailed, { folderId: null })}
              >
                <CanvasIcon className="size-3.5 shrink-0 opacity-70" />
                {t("workspace:canvasFiles")}
              </MenuItem>
              {destinations.length > 0 && <MenuSeparator />}
              {destinations.map(({ folder, depth }) => (
                <MenuItem
                  key={folder.id}
                  data-folder-depth={depth}
                  disabled={resource.folderId === folder.id}
                  style={canvasFolderRowIndent(depth)}
                  onClick={() => update(resource, moveFailed, { folderId: folder.id })}
                >
                  <FolderIcon className="size-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{folder.title}</span>
                </MenuItem>
              ))}
            </ComposerPickerMenuSubPopup>
          </MenuSub>
        )}
        {!archived && resource.kind === "work" && (
          <MenuSub>
            <MenuSubTrigger disabled={busy}>{t("workspace:canvasProject")}</MenuSubTrigger>
            <ComposerPickerMenuSubPopup>
              <MenuRadioGroup
                value={resource.projectId ?? ""}
                onValueChange={(value: string) =>
                  update(
                    resource,
                    t("workspace:canvasProjectChangeFailed", { title: resource.title }),
                    { projectId: (value || null) as ProjectId | null },
                  )
                }
              >
                <MenuRadioItem value="">{t("workspace:canvasStandalone")}</MenuRadioItem>
                {projects.map((project) => (
                  <MenuRadioItem key={project.id} value={project.id}>
                    <span className="truncate">{project.name}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </ComposerPickerMenuSubPopup>
          </MenuSub>
        )}
        <MenuSeparator />
        <MenuItem
          disabled={busy || blockedByFolder}
          onClick={() =>
            resource.archivedAt
              ? update(resource, t("workspace:canvasRestoreFailed", { title: resource.title }), {
                  archived: false,
                })
              : archive(resource)
          }
        >
          {blockedByFolder
            ? t("workspace:canvasRestoreFolderFirst")
            : resource.archivedAt
              ? t("workspace:canvasRestore")
              : t("workspace:canvasArchive")}
        </MenuItem>
      </>,
      anchor,
    );
  };
  const openContextMenu = (entry: LibraryEntry) => (event: MouseEvent) => {
    event.preventDefault();
    setContextMenu({ entry, position: { x: event.clientX, y: event.clientY } });
  };
  const saveResource = async (fields: CanvasResourceFields) => {
    if (!dialog) return;
    const api = ensureNativeApi().canvas;
    if (dialog.kind === "folder")
      await api.createFolder({ id: dialog.id, title: fields.title, folderId: fields.folderId });
    else {
      const work = await api.create({ id: dialog.id, ...fields });
      await navigate({
        to: "/canvas/$workId",
        params: { workId: work.id },
        search: { page: work.pages[0]!.id, chat: undefined },
      });
    }
    await refreshList(client);
  };
  const entryProps = (entry: LibraryEntry) => {
    const shared = {
      menu: entryMenu(entry),
      onOpen: () => open(entry),
      onContextMenu: openContextMenu(entry),
    };
    if (entry.kind === "folder")
      return {
        ...shared,
        title: entry.title,
        preview: <FolderIcon className="size-4 text-muted-foreground" />,
        "data-canvas-folder": entry.id,
      };
    const title = isResource(entry) ? entry.title : mediaTitle(entry);
    return {
      ...shared,
      title,
      openLabel: t("workspace:canvasOpenWork", { title }),
      subtitle: (
        <>
          {type === "all" && `${t(ITEM_LABELS[entry.kind])} · `}
          {entry.kind === "work"
            ? t("workspace:canvasPageCount", { count: entry.pageCount })
            : entry.threadTitle}
          {" · "}
          <LibraryUpdatedAt value={entry.updatedAt} view={view} onOpen={() => open(entry)} />
        </>
      ),
      ...(entry.kind === "work"
        ? {
            preview: <CanvasPreview work={entry} view={view} />,
            sheet: workSheet(entry),
            indicator: <WorkAgentIndicator workId={entry.id} />,
            "data-canvas-work": entry.id,
          }
        : {
            preview: <CanvasMediaPreview item={entry} view={view} />,
            sheet: mediaSheet(entry),
            "data-canvas-media": entry.id,
          }),
    };
  };
  const empty = shown.data !== undefined && items.length === 0 && shownFolders.length === 0;
  const emptyLabels = (): readonly [string, string | null] => {
    if (searching) return [t("workspace:canvasSearchEmpty", { query: debouncedSearch }), null];
    if (type !== "designs") {
      const [title, hint] = EMPTY_LABELS[type];
      return [t(title), t(hint)];
    }
    if (archived) return [t("workspace:canvasArchiveEmpty"), null];
    if (section === "files" && folderId)
      return [t("workspace:canvasFolderEmpty"), t("workspace:canvasFolderEmptyHint")];
    return [t("workspace:canvasEmpty"), t("workspace:canvasEmptyHint")];
  };
  const [emptyTitle, emptyHint] = emptyLabels();
  const searchLabel = t(designs ? "workspace:canvasSearch" : "workspace:canvasLibrarySearch");
  const sectionPicker = (
    <SegmentedPicker<Section>
      variant="buttons"
      size={designsOnly ? "default" : "sm"}
      ariaLabel={t("workspace:canvasLibrarySections")}
      value={section}
      disabled={!connection.supported}
      onValueChange={(next) => goTo(next)}
      options={[
        { value: "recent", label: t("workspace:canvasRecent") },
        { value: "files", label: t("workspace:canvasFiles") },
        { value: "archive", label: t("workspace:canvasArchive") },
      ]}
    />
  );
  const newDesign = () =>
    connection.locked ? chooseType("designs") : setDialog({ kind: "work", id: randomUUID() });
  const createDisabled = connection.disconnected || !connection.capabilitiesKnown;
  const nextView = view === "grid" ? "list" : "grid";
  const nextViewLabel = t(
    nextView === "grid" ? "workspace:canvasGridView" : "workspace:canvasListView",
  );
  const rootLabel = archived ? t("workspace:canvasArchive") : t("workspace:canvasFiles");

  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader>
          <WorkspaceSurfaceComputerPicker path="/canvas" />
        </RouteSurfaceHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto [scrollbar-gutter:stable_both-edges] px-5 pt-6 pb-16 text-foreground sm:px-8 sm:pt-10">
          <div className="mx-auto w-full max-w-5xl space-y-7">
            <div className="space-y-4">
              <h1 className="text-3xl font-medium tracking-tight">{t("workspace:canvasTitle")}</h1>
              <div className="flex min-h-8 flex-wrap items-center gap-3">
                {designsOnly ? (
                  sectionPicker
                ) : (
                  <SegmentedPicker<LibraryType>
                    variant="underline"
                    ariaLabel={t("workspace:canvasLibraryTypes")}
                    value={type}
                    onValueChange={chooseType}
                    options={LIBRARY_TYPES.map((value) => ({
                      value,
                      label: t(TYPE_LABELS[value]),
                    }))}
                  />
                )}
                {!locked && (
                  <div className="ms-auto flex min-w-0 items-center gap-1">
                    {searchOpen || search ? (
                      <div className="w-56 max-w-full">
                        <SearchInput
                          autoFocus
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          onBlur={() => setSearchOpen(false)}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            setSearch("");
                            setSearchOpen(false);
                          }}
                          placeholder={searchLabel}
                          aria-label={searchLabel}
                        />
                      </div>
                    ) : (
                      <IconButton
                        size="icon-sm"
                        label={searchLabel}
                        tooltip={searchLabel}
                        onClick={() => setSearchOpen(true)}
                      >
                        <SearchIcon className="size-4" />
                      </IconButton>
                    )}
                    <IconButton
                      size="icon-sm"
                      label={nextViewLabel}
                      tooltip={nextViewLabel}
                      onClick={() => setView(nextView)}
                    >
                      {nextView === "grid" ? (
                        <GridViewIcon className="size-4" />
                      ) : (
                        <ListViewIcon className="size-4" />
                      )}
                    </IconButton>
                    {designs && (
                      <IconButton
                        size="icon-sm"
                        label={t("workspace:canvasNew")}
                        tooltip={t("workspace:canvasNew")}
                        disabled={!connection.supported || connection.disconnected}
                        onClick={newDesign}
                      >
                        <PlusSignIcon className="size-4" />
                      </IconButton>
                    )}
                    {type === "artifact" && <NewArtifactButton disabled={createDisabled} />}
                    {type === "all" && (
                      <CanvasCreateMenu disabled={createDisabled} onDesign={newDesign} />
                    )}
                  </div>
                )}
              </div>
            </div>
            {type === "all" && !search && !searching && (
              <CanvasCreateTiles disabled={createDisabled} onDesign={newDesign} />
            )}
            {!designsOnly && designs && !locked && sectionPicker}
            {designs && !locked && section !== "recent" && !searching && (
              <div className="flex flex-wrap items-center gap-1">
                <nav aria-label={t("workspace:canvasFolder")} className="flex items-center gap-1">
                  {[null, ...trail].map((folder, index) => {
                    const current = index === trail.length;
                    return (
                      <span key={folder?.id ?? "root"} className="flex items-center gap-1">
                        {index > 0 && (
                          <span className="text-ui-sm text-[var(--color-text-foreground-tertiary)]">
                            /
                          </span>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-current={current ? "page" : undefined}
                          onClick={() => goTo(null, folder?.id ?? null)}
                        >
                          {folder?.title ?? rootLabel}
                        </Button>
                      </span>
                    );
                  })}
                </nav>
                {trail.at(-1) && resourceMenu(trail.at(-1)!)}
                {section === "files" && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ms-auto"
                    disabled={!writable}
                    onClick={() => setDialog({ kind: "folder", id: randomUUID() })}
                  >
                    {t("workspace:canvasNewFolder")}
                  </Button>
                )}
              </div>
            )}
            {(shown.isError || connection.disconnected) && (
              <div className="flex items-center gap-3 text-ui-sm text-destructive" role="alert">
                {connection.disconnected
                  ? t("workspace:designSyncFailed")
                  : t("workspace:designLoadFailed")}
                <Button variant="outline" size="sm" onClick={() => void shown.refetch()}>
                  {t("workspace:designRetry")}
                </Button>
              </div>
            )}
            {locked && <CanvasProLockedState />}
            {!ready && !locked && (
              <p className="py-12 text-center text-ui text-muted-foreground" role="status">
                {waiting ? t("workspace:designLoading") : t("workspace:canvasHostUnavailable")}
              </p>
            )}
            {ready && shown.data?.unavailableIds.length ? (
              <p className="text-ui-sm text-destructive" role="alert">
                {t("workspace:canvasUnreadable", { count: shown.data.unavailableIds.length })}
              </p>
            ) : null}
            {!ready ? null : firstLoad ? (
              <CanvasLibrarySkeleton view={view} label={t("workspace:designLoading")} />
            ) : empty ? (
              <div className="flex flex-col items-center gap-3 py-20 text-center" role="status">
                <CanvasIcon className="size-10 text-[var(--color-text-foreground-tertiary)]" />
                <h2 className="text-ui-lg font-medium">{emptyTitle}</h2>
                {emptyHint && (
                  <p className="max-w-md text-ui-sm text-muted-foreground">{emptyHint}</p>
                )}
              </div>
            ) : view === "grid" ? (
              <>
                {shownFolders.length > 0 && (
                  <div className={GRID_CLASS_NAME}>
                    {shownFolders.map((folder) => (
                      <div
                        key={folder.id}
                        data-canvas-folder={folder.id}
                        className={cn(
                          "group/folder-card h-12 rounded-xl p-1",
                          CANVAS_SURFACE_CLASS_NAME,
                        )}
                        onContextMenu={openContextMenu(folder)}
                      >
                        <div className="flex h-full items-center gap-1 rounded-lg pe-2 transition-colors group-hover/folder-card:bg-[var(--color-background-button-secondary-hover)]">
                          <button
                            type="button"
                            className="flex h-full min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-start text-ui-sm font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            onClick={() => open(folder)}
                          >
                            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate">{folder.title}</span>
                          </button>
                          {resourceMenu(folder)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className={GRID_CLASS_NAME}>
                  {items.map((item) => (
                    <LibraryGridCard key={entryKey(item)} {...entryProps(item)} />
                  ))}
                </div>
              </>
            ) : (
              <ul className="-mx-2 flex flex-col" aria-label={t("workspace:canvasTitle")}>
                {[...shownFolders, ...items].map((entry) => (
                  <LibraryListRow key={entryKey(entry)} {...entryProps(entry)} />
                ))}
              </ul>
            )}
            {ready && shown.data && shown.data.total > PAGE_SIZE && (
              <div className="flex items-center justify-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  {t("workspace:canvasPrevious")}
                </Button>
                <span className="text-ui-sm text-muted-foreground">
                  {offset + 1}–{Math.min(offset + PAGE_SIZE, shown.data.total)} / {shown.data.total}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + PAGE_SIZE >= shown.data.total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  {t("workspace:canvasNext")}
                </Button>
              </div>
            )}
          </div>
        </div>
        {dialog && (
          <CanvasResourceDialog
            key={dialog.id}
            title={t(
              dialog.kind === "folder" ? "workspace:canvasNewFolder" : "workspace:canvasNew",
            )}
            initial={{
              title: "",
              folderId: designs && section === "files" && !searching ? folderId : null,
              projectId: null,
            }}
            folders={folders.filter((folder) => !folder.archivedAt)}
            work={dialog.kind === "work"}
            onClose={() => setDialog(null)}
            onSave={saveResource}
          />
        )}
        {contextMenu &&
        contextAnchor &&
        (contextMenu.entry.kind !== "artifact" ||
          artifactVisibleToOwner(contextMenu.entry.visual, ownerScope))
          ? entryMenu(contextMenu.entry, contextAnchor)
          : null}
        {pdf && <CanvasPdfDialog item={pdf} onClose={() => setPdf(null)} />}
        <ExpandedImageOverlay
          expandedImage={expandedImage}
          onClose={closeExpandedImage}
          onNavigate={navigateExpandedImage}
          portalToBody
        />
        <RenameDialog
          open={renameOpen}
          title={t(
            renaming?.kind === "folder"
              ? "workspace:canvasRenameFolder"
              : "workspace:canvasRenameWork",
          )}
          initialValue={renaming?.title ?? ""}
          maxLength={120}
          onOpenChange={setRenameOpen}
          onSave={async (title) => {
            const resource = renaming;
            if (!resource || title === resource.title) return;
            try {
              await ensureNativeApi().canvas.update({ id: resource.id, title });
            } catch (cause) {
              reportFailure(t("workspace:canvasRenameFailed", { title: resource.title }), cause);
              throw cause;
            }
            await refreshList(client);
          }}
        />
      </RouteSurface>
    </RouteInsetSurface>
  );
}
