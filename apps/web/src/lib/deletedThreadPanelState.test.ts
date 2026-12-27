import {
  type ComputerEvent,
  type DeviceOpenPaneRequestedEvent,
  type OrchestrationShellStreamEvent,
  type ThreadBrowserState,
  type ThreadComputerState,
  type ThreadDeviceState,
  ThreadId,
} from "@synara/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const execution = vi.hoisted(() => ({ remote: null as object | null }));
vi.mock("./hosts/executionContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hosts/executionContext")>()),
  readExecutionContext: () => execution,
}));

import { useBrowserStateStore } from "../browserStateStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { useComputerStateStore } from "../computerStateStore";
import { useDeviceStateStore } from "../deviceStateStore";
import { useStore } from "../store";
import { forgetRemovedThreadPanels } from "./deletedThreadPanelState";

const forgetThread = vi.fn();
let threadId: ThreadId;
let threadCount = 0;

function removed(id = threadId): OrchestrationShellStreamEvent {
  return { kind: "thread-removed", sequence: 1, threadId: id };
}

function pushPanelStates(id = threadId) {
  useBrowserStateStore.getState().upsertThreadState({
    threadId: id,
    version: 1,
    open: true,
    activeTabId: "tab",
    tabs: [{ id: "tab", url: "https://example.test/", title: "Example", lastCommittedUrl: null }],
    lastError: null,
  } as unknown as ThreadBrowserState);
  useComputerStateStore
    .getState()
    .upsertThreadState({ threadId: id, version: 1, windows: [] } as unknown as ThreadComputerState);
  useComputerStateStore.getState().recordAction({
    type: "computer.action",
    threadId: id,
  } as unknown as Extract<ComputerEvent, { type: "computer.action" }>);
  useDeviceStateStore.getState().upsertThreadState({
    threadId: id,
    version: 1,
    attachedDeviceUdid: "device",
  } as unknown as ThreadDeviceState);
  useDeviceStateStore
    .getState()
    .queueOpenRequest({ threadId: id } as unknown as DeviceOpenPaneRequestedEvent);
}

function panelStateCount(id = threadId) {
  const browser = useBrowserStateStore.getState();
  const computer = useComputerStateStore.getState();
  const device = useDeviceStateStore.getState();
  return [
    browser.threadStatesByThreadId,
    browser.recentHistoryByThreadId,
    computer.threadStatesByThreadId,
    computer.lastActionByThreadId,
    device.threadStatesByThreadId,
    device.pendingOpenRequests,
  ].filter((record) => Object.hasOwn(record, id)).length;
}

beforeEach(() => {
  threadCount += 1;
  threadId = ThreadId.makeUnsafe(`thread-panels-${threadCount}`);
  execution.remote = null;
  forgetThread.mockReset().mockResolvedValue(undefined);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name),
  });
  vi.stubGlobal("window", { desktopBridge: { browser: { forgetThread } } });
});

afterEach(() => {
  useBrowserStateStore.setState(useBrowserStateStore.getInitialState(), true);
  useComputerStateStore.setState(useComputerStateStore.getInitialState(), true);
  useDeviceStateStore.setState(useDeviceStateStore.getInitialState(), true);
  useStore.setState(useStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

it("drops the panel state of a deleted thread and ignores its late pushes", () => {
  const other = ThreadId.makeUnsafe("thread-panels-other");
  pushPanelStates();
  pushPanelStates(other);
  expect(panelStateCount()).toBe(6);

  forgetRemovedThreadPanels([removed()]);
  expect(panelStateCount()).toBe(0);
  expect(forgetThread).toHaveBeenCalledExactlyOnceWith({ threadId });

  pushPanelStates();
  expect(panelStateCount()).toBe(0);
  expect(panelStateCount(other)).toBe(6);
});

it("drops browser history left by an earlier run", () => {
  useBrowserStateStore.setState({
    recentHistoryByThreadId: {
      [threadId]: [{ url: "https://example.test/", title: "Example", tabId: "tab" }],
    },
  });
  forgetRemovedThreadPanels([removed()]);
  expect(panelStateCount()).toBe(0);
});

it("keeps panels when the deleted id is still a draft or was created again", () => {
  pushPanelStates();
  useComposerDraftStore.setState({ draftThreadsByThreadId: { [threadId]: {} as never } });
  forgetRemovedThreadPanels([removed()]);
  expect(panelStateCount()).toBe(6);
  expect(forgetThread).not.toHaveBeenCalled();

  useComposerDraftStore.setState({ draftThreadsByThreadId: {} });
  forgetRemovedThreadPanels([removed()]);
  expect(panelStateCount()).toBe(0);

  useStore.setState({ threadShellById: { [threadId]: {} as never } });
  pushPanelStates();
  expect(panelStateCount()).toBe(6);
});

it("keeps archived threads", () => {
  pushPanelStates();
  forgetRemovedThreadPanels([
    {
      kind: "thread-upserted",
      sequence: 1,
      thread: { id: threadId, archivedAt: "2026-01-01T00:00:00.000Z" },
    } as unknown as OrchestrationShellStreamEvent,
  ]);
  expect(panelStateCount()).toBe(6);
  expect(forgetThread).not.toHaveBeenCalled();
});

it("leaves this computer's browser alone when the deleted thread ran on another one", () => {
  execution.remote = {};
  pushPanelStates();
  forgetRemovedThreadPanels([removed()]);
  expect(panelStateCount()).toBe(0);
  expect(forgetThread).not.toHaveBeenCalled();
});
