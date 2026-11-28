// FILE: wsCanvasRpc.test.ts
// Purpose: Every `canvas.*` RPC and the canvas event stream refuse without Synara Pro (the
//          stable PRO_REQUIRED error, nothing written) and serve with it.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  type CanvasStreamEvent,
  DESIGN_CANVAS_PRO_REQUIRED_CODE,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DESIGN_CANVAS_OPT_IN_ENV } from "./designCanvasAccess";
import {
  emitProEntitlementChange,
  registerProEntitlement,
  type ProEntitlementSource,
} from "./proEntitlementRegistry";
import { makeCanvasRpcHandlers } from "./wsCanvasRpc";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  registerProEntitlement(undefined);
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup() {
  const stateDir = await mkdtemp(path.join(tmpdir(), "synara-canvas-rpc-"));
  directories.push(stateDir);
  const handlers = makeCanvasRpcHandlers({
    stateDir,
    projectExists: () => Effect.succeed(true),
    guardEventStream: (_clientId, stream) => stream,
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

/** Inputs that would succeed or fail on their own merits; the gate must answer first. */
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

  it("refuse every method and the event stream without Synara Pro, writing nothing", async () => {
    vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
    proState.pro = false;
    registerProEntitlement(proSource);
    const { stateDir, handlers } = await setup();
    for (const [method, handler] of Object.entries(handlers) as Array<[string, AnyHandler]>) {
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
