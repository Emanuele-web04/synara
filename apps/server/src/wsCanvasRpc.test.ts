import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  type CanvasStreamEvent,
  DESIGN_CANVAS_PRO_REQUIRED_CODE,
  ThreadId,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CanvasMediaQueryShape } from "./canvasMediaQuery";
import { DESIGN_CANVAS_OPT_IN_ENV } from "./designCanvasAccess";
import {
  emitProEntitlementChange,
  registerProEntitlement,
  type ProEntitlementSource,
} from "./proEntitlementRegistry";
import { makeCanvasRpcHandlers } from "./wsCanvasRpc";

const directories: string[] = [];
const noMedia: CanvasMediaQueryShape["list"] = () => Effect.succeed({ items: [], total: 0 });
afterEach(async () => {
  vi.unstubAllEnvs();
  registerProEntitlement(undefined);
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup(listMedia = noMedia) {
  const stateDir = await mkdtemp(path.join(tmpdir(), "synara-canvas-rpc-"));
  directories.push(stateDir);
  const handlers = makeCanvasRpcHandlers({
    stateDir,
    projectExists: () => Effect.succeed(true),
    guardEventStream: (_clientId, stream) => stream,
    listMedia,
    toRpcError: (cause, fallbackMessage) =>
      Schema.is(WsRpcError)(cause) ? cause : new WsRpcError({ message: fallbackMessage }),
  });
  return { stateDir, handlers };
}

const proState = { pro: false };
const proSource: ProEntitlementSource = {
  current: () =>
    proState.pro
      ? { pro: true, reason: "pro", validUntil: null }
      : { pro: false, reason: "not-subscribed", validUntil: null },
  refresh: async () => {},
  signedOut: () => {},
  observe: () => {},
};

type Handlers = Awaited<ReturnType<typeof setup>>["handlers"];
type AnyHandler = (input: unknown, options: { clientId: number }) => unknown;

const inputs: Record<string, unknown> = {
  [WS_METHODS.canvasCreate]: { id: "work", title: "Work" },
  [WS_METHODS.canvasCreateFolder]: { id: "folder", title: "Folder" },
  [WS_METHODS.canvasUpdate]: { id: "work", title: "Renamed" },
  [WS_METHODS.canvasDuplicate]: { workId: "work", id: "copy", title: "Copy" },
  [WS_METHODS.canvasList]: {},
  [WS_METHODS.canvasGet]: { workId: "work" },
};

describe("canvas RPCs", () => {
  it("cover exactly the canvas.* methods", async () => {
    const { handlers } = await setup();
    const canvasMethods = Object.values(WS_METHODS).filter((method) =>
      method.startsWith("canvas."),
    );
    expect(Object.keys(handlers).toSorted()).toEqual(canvasMethods.toSorted());
  });

  it("refuse every design method and the event stream without Synara Pro, writing nothing", async () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    proState.pro = false;
    registerProEntitlement(proSource);
    const { stateDir, handlers } = await setup();
    for (const [method, handler] of Object.entries(handlers) as Array<[string, AnyHandler]>) {
      if (method === WS_METHODS.canvasLibraryItems) continue;
      const result = handler(inputs[method] ?? {}, { clientId: 1 });
      const exit = Stream.isStream(result)
        ? await Effect.runPromiseExit(Stream.runCollect(result as Stream.Stream<unknown, unknown>))
        : await Effect.runPromiseExit(result as Effect.Effect<unknown, unknown>);
      expect(Exit.isFailure(exit), method).toBe(true);
      if (Exit.isFailure(exit))
        expect(Cause.squash(exit.cause), method).toMatchObject({
          code: DESIGN_CANVAS_PRO_REQUIRED_CODE,
          message: "Synara Design requires Synara Alto (Pro).",
        });
    }
    expect(await readdir(stateDir)).toEqual([]);
  });

  it("serve with Synara Pro or the development opt-in", async () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
    const { handlers } = await setup();
    await Effect.runPromise(handlers[WS_METHODS.canvasCreate]({ id: "work", title: "Work" }));
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    proState.pro = true;
    registerProEntitlement(proSource);
    const listed = await Effect.runPromise(handlers[WS_METHODS.canvasList]({}));
    expect(listed.works.map((work) => work.id)).toEqual(["work"]);
  });

  it("merges works with chat media by date, and serves the media alone without Synara Pro", async () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
    const image = (id: string, updatedAt: string) => ({
      kind: "image" as const,
      id,
      title: id,
      threadId: ThreadId.makeUnsafe("thread"),
      threadTitle: "Chat",
      updatedAt,
    });
    const media = [
      image("newer", "2999-01-01T00:00:00.000Z"),
      image("older", "2001-01-01T00:00:00.000Z"),
    ];
    const listMedia = vi.fn<CanvasMediaQueryShape["list"]>(({ limit }) =>
      Effect.succeed({ items: media.slice(0, limit), total: media.length }),
    );
    const { handlers } = await setup(listMedia);
    await Effect.runPromise(handlers[WS_METHODS.canvasCreate]({ id: "work", title: "Work" }));
    const read = async (input: Parameters<(typeof handlers)["canvas.libraryItems"]>[0]) => {
      const result = await Effect.runPromise(handlers[WS_METHODS.canvasLibraryItems](input));
      return { ids: result.items.map((item) => item.id), total: result.total };
    };

    expect(await read({})).toEqual({ ids: ["newer", "work", "older"], total: 3 });
    expect(await read({ offset: 1, limit: 1 })).toEqual({ ids: ["work"], total: 3 });
    expect(await read({ kind: "image" })).toEqual({ ids: ["newer", "older"], total: 2 });
    expect(listMedia).toHaveBeenLastCalledWith({ kind: "image", search: undefined, limit: 50 });

    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    proState.pro = false;
    registerProEntitlement(proSource);
    expect(await read({})).toEqual({ ids: ["newer", "older"], total: 2 });
    expect(await read({ kind: "image" })).toEqual({ ids: ["newer", "older"], total: 2 });
  });

  it("goes quiet when Pro lapses mid-subscription and repairs with a full refetch when it returns", async () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    proState.pro = true;
    registerProEntitlement(proSource);
    const { handlers } = await setup();
    const events: CanvasStreamEvent[] = [];
    const fiber = Effect.runFork(
      Stream.runForEach(
        (handlers as Handlers)[WS_METHODS.subscribeCanvasEvents](undefined, { clientId: 1 }),
        (event) => Effect.sync(() => events.push(event)),
      ),
    );
    try {
      await vi.waitFor(() => expect(events).toEqual([{ type: "changed" }]));
      await Effect.runPromise(handlers[WS_METHODS.canvasCreate]({ id: "work", title: "Work" }));
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(1));
      events.length = 0;

      proState.pro = false;
      emitProEntitlementChange();
      const refused = await Effect.runPromiseExit(
        handlers[WS_METHODS.canvasUpdate]({ id: "work", title: "Renamed" }),
      );
      expect(Exit.isFailure(refused)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toEqual([]);

      proState.pro = true;
      emitProEntitlementChange();
      await vi.waitFor(() => expect(events).toEqual([{ type: "changed" }]));
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
    }
  });
});
