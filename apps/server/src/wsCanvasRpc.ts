import {
  type CanvasAddFontInput,
  type CanvasAssetInput,
  type CanvasCopyAssetsInput,
  type CanvasChatSelectionInput,
  type CanvasImportImageInput,
  type CanvasLibraryItemsInput,
  type CanvasStreamEvent,
  type CanvasSubmitRenderInput,
  type CanvasTurnActivityInput,
  type CanvasWorkInput,
  type ProjectId,
  WS_METHODS,
  type WsRpcError,
} from "@synara/contracts";
import { Effect, Option, Queue, Stream } from "effect";

import { canvasImageAsset } from "./canvasAssets";
import { setCanvasChatSelection } from "./canvasChatSelection";
import { makeCanvasFontService } from "./canvasFonts";
import { makeCanvasLibraryStore } from "./canvasLibraryStore";
import type { CanvasMediaQueryShape } from "./canvasMediaQuery";
import { registerCanvasRenderClient, submitCanvasRender } from "./canvasRenderRequests";
import {
  designCanvasProRequiredError,
  isDesignCanvasEnabled,
  onDesignCanvasAccessChange,
} from "./designCanvasAccess";

type CanvasLibraryStore = ReturnType<typeof makeCanvasLibraryStore>;

export interface CanvasRpcHandlerDeps {
  readonly stateDir: string;
  readonly projectExists: (projectId: ProjectId) => Effect.Effect<boolean, unknown>;
  readonly guardEventStream: (
    clientId: number,
    stream: Stream.Stream<CanvasStreamEvent>,
  ) => Stream.Stream<CanvasStreamEvent, WsRpcError>;
  readonly listMedia: CanvasMediaQueryShape["list"];
  readonly toRpcError: (cause: unknown, fallbackMessage: string) => WsRpcError;
}

export function makeCanvasRpcHandlers(deps: CanvasRpcHandlerDeps) {
  const canvasLibrary = makeCanvasLibraryStore(deps.stateDir);
  const canvasFonts = makeCanvasFontService({ stateDir: deps.stateDir });
  const gate = Effect.suspend(() =>
    isDesignCanvasEnabled() ? Effect.void : Effect.fail(designCanvasProRequiredError()),
  );
  const withRpcError = <A>(effect: Effect.Effect<A, unknown>) =>
    effect.pipe(Effect.mapError((cause) => deps.toRpcError(cause, "Canvas operation failed")));
  const canvasEffect = <A>(make: () => Effect.Effect<A, unknown>) =>
    gate.pipe(Effect.flatMap(() => withRpcError(make())));
  const canvasRpc = <A>(run: () => Promise<A>) =>
    canvasEffect(() => Effect.tryPromise({ try: run, catch: (error) => error }));
  const withDesignProject = <A>(projectId: ProjectId | null | undefined, run: () => Promise<A>) =>
    canvasEffect(() =>
      projectId
        ? deps
            .projectExists(projectId)
            .pipe(
              Effect.flatMap((exists) =>
                exists
                  ? Effect.tryPromise({ try: run, catch: (error) => error })
                  : Effect.fail(new Error("Project not found.")),
              ),
            )
        : Effect.tryPromise({ try: run, catch: (error) => error }),
    );

  const events = Stream.callback<CanvasStreamEvent>((queue) =>
    Effect.gen(function* () {
      const publish = (event: CanvasStreamEvent) => {
        // Losing Pro silences an open subscription instead of failing it, since a failed stream reconnects the client's whole socket.
        if (!isDesignCanvasEnabled()) return;
        Effect.runFork(Queue.offer(queue, event).pipe(Effect.asVoid));
      };
      const unsubscribe = canvasLibrary.subscribe(publish);
      const releaseRenderer = registerCanvasRenderClient();
      const unwatch = onDesignCanvasAccessChange(({ access }) => {
        if (access === "granted") publish({ type: "changed" });
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unwatch();
          unsubscribe();
          releaseRenderer();
        }),
      );
      publish({ type: "changed" });
    }),
  );

  return {
    [WS_METHODS.subscribeCanvasEvents]: (
      _input: unknown,
      { clientId }: { readonly clientId: number },
    ) =>
      isDesignCanvasEnabled()
        ? deps.guardEventStream(clientId, events)
        : Stream.fail(designCanvasProRequiredError()),
    [WS_METHODS.canvasList]: (input: Parameters<CanvasLibraryStore["list"]>[0]) =>
      canvasRpc(() => canvasLibrary.list(input)),
    [WS_METHODS.canvasLibraryItems]: ({
      kind,
      search,
      offset = 0,
      limit = 50,
    }: CanvasLibraryItemsInput) =>
      // Chat media is free; only the designs mixed into it need Pro.
      withRpcError(
        Effect.gen(function* () {
          const window = { search, limit: offset + limit };
          const media = yield* deps.listMedia({ ...window, kind });
          const designs =
            kind || !isDesignCanvasEnabled()
              ? null
              : yield* Effect.tryPromise(() => canvasLibrary.list({ ...window, archived: false }));
          return {
            items: [...media.items, ...(designs?.works ?? [])]
              .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(offset, offset + limit),
            total: media.total + (designs?.total ?? 0),
            unavailableIds: designs?.unavailableIds ?? [],
          };
        }),
      ),
    [WS_METHODS.canvasGet]: (input: CanvasWorkInput) =>
      canvasRpc(() => canvasLibrary.get(input.workId)),
    [WS_METHODS.canvasGetAsset]: (input: CanvasAssetInput) =>
      canvasRpc(() => canvasLibrary.getAsset(input.workId, input.assetId)),
    [WS_METHODS.canvasCopyAssets]: (input: CanvasCopyAssetsInput) =>
      canvasRpc(() => canvasLibrary.copyAssets(input)),
    [WS_METHODS.canvasCreate]: (input: Parameters<CanvasLibraryStore["create"]>[0]) =>
      withDesignProject(input.projectId, () => canvasLibrary.create(input)),
    [WS_METHODS.canvasCreateFolder]: (input: Parameters<CanvasLibraryStore["createFolder"]>[0]) =>
      canvasRpc(() => canvasLibrary.createFolder(input)),
    [WS_METHODS.canvasUpdate]: (input: Parameters<CanvasLibraryStore["update"]>[0]) =>
      withDesignProject(input.projectId, () => canvasLibrary.update(input)),
    [WS_METHODS.canvasDuplicate]: (input: Parameters<CanvasLibraryStore["duplicate"]>[0]) =>
      canvasRpc(() => canvasLibrary.duplicate(input)),
    [WS_METHODS.canvasChangePages]: (input: Parameters<CanvasLibraryStore["changePages"]>[0]) =>
      canvasRpc(() => canvasLibrary.changePages(input)),
    [WS_METHODS.canvasBindChat]: (input: Parameters<CanvasLibraryStore["bindChat"]>[0]) =>
      canvasRpc(() => canvasLibrary.bindChat(input)),
    [WS_METHODS.canvasLayout]: (input: Parameters<CanvasLibraryStore["layout"]>[0]) =>
      canvasRpc(() => canvasLibrary.layout(input)),
    [WS_METHODS.canvasEditLayers]: (input: Parameters<CanvasLibraryStore["editLayers"]>[0]) =>
      canvasRpc(async () => {
        const result = await canvasLibrary.editLayers(input);
        return {
          work: result.work,
          createdNodeIds: result.createdNodeIds,
          dropped: result.dropped,
        };
      }),
    [WS_METHODS.canvasRestoreFrames]: (input: Parameters<CanvasLibraryStore["restoreFrames"]>[0]) =>
      canvasRpc(() => canvasLibrary.restoreFrames(input)),
    [WS_METHODS.canvasChangeComments]: (
      input: Parameters<CanvasLibraryStore["changeComments"]>[0],
    ) => canvasRpc(() => canvasLibrary.changeComments(input, { kind: "user" })),
    [WS_METHODS.canvasImportImage]: (input: CanvasImportImageInput) =>
      canvasRpc(() => canvasLibrary.putAssets(input.workId, [canvasImageAsset(input)])),
    [WS_METHODS.canvasFontCatalog]: () => canvasRpc(() => canvasFonts.catalog()),
    [WS_METHODS.canvasAddFont]: (input: CanvasAddFontInput) =>
      canvasRpc(async () =>
        canvasLibrary.putAssets(input.workId, await canvasFonts.download(input.family)),
      ),
    [WS_METHODS.canvasTurnActivity]: (input: CanvasTurnActivityInput) =>
      canvasRpc(async () => ({
        activities: await canvasLibrary.turnActivity(input.threadId),
      })),
    [WS_METHODS.canvasRestoreTurn]: (input: Parameters<CanvasLibraryStore["restoreTurn"]>[0]) =>
      canvasRpc(() => canvasLibrary.restoreTurn(input)),
    [WS_METHODS.canvasSubmitRender]: (input: CanvasSubmitRenderInput) =>
      canvasRpc(async () => ({ accepted: submitCanvasRender(input) })),
    [WS_METHODS.canvasSetChatSelection]: (input: CanvasChatSelectionInput) =>
      canvasRpc(async () => {
        setCanvasChatSelection(input);
        return {};
      }),
  };
}

export const projectExistsFrom =
  <E>(lookup: (projectId: ProjectId) => Effect.Effect<Option.Option<unknown>, E>) =>
  (projectId: ProjectId) =>
    lookup(projectId).pipe(Effect.map(Option.isSome));
