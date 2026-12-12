import { ThreadId } from "@synara/contracts";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../index.css";

const route = vi.hoisted(() => ({ threadId: "toast-thread" }));
vi.mock("@tanstack/react-router", () => ({ useParams: () => route.threadId }));
vi.mock("../../hooks/useDiffRouteSearch", () => ({ useDiffRouteSearch: () => ({}) }));

import { ToastProvider, toastManager } from "./toast";
import { buildGitActionFailureToast } from "../GitActionsControl.logic";

let root: Root;
let host: HTMLDivElement;

function renderToasts() {
  flushSync(() =>
    root.render(
      <ToastProvider>
        <button data-testid="outside">Outside the toast</button>
      </ToastProvider>,
    ),
  );
}

function dismissButton(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('[data-slot="toast-close"]')!;
}

function addTimedToast(onClose: () => void) {
  flushSync(() =>
    toastManager.add({
      title: "Thread notice",
      timeout: 0,
      onClose,
      data: { threadId: ThreadId.makeUnsafe("toast-thread"), dismissAfterVisibleMs: 1_000 },
    }),
  );
}

it("shows the failed Git step and copyable error until dismissed", async () => {
  const message = "Codex authentication failed (401 Unauthorized). Check credentials in Settings.";
  flushSync(() =>
    toastManager.add(
      buildGitActionFailureToast({
        message,
        phase: "pr",
        threadId: ThreadId.makeUnsafe("toast-thread"),
      }),
    ),
  );
  expect(document.querySelector('[data-slot="toast-description"]')?.textContent).toBe(message);
  expect(document.querySelector('[data-slot="toast-title"]')?.textContent).toBe(
    "PR creation failed",
  );
  expect(document.querySelector('button[aria-label="Copy error message"]')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(document.querySelector('[data-slot="toast-description"]')?.textContent).toBe(message);
});

beforeEach(() => {
  route.threadId = "toast-thread";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  renderToasts();
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("toast focus and visible lifetime", () => {
  it("counts down five visible seconds around dismiss without running either update action", async () => {
    const onClose = vi.fn();
    const onClick = vi.fn();
    flushSync(() =>
      toastManager.add({
        type: "warning",
        title: "3 provider updates available",
        timeout: 0,
        onClose,
        actionProps: { children: "Review updates", onClick },
        data: {
          dismissAfterVisibleMs: 5_000,
          showCountdown: true,
          secondaryActionProps: { children: "Update all", onClick },
        },
      }),
    );
    const button = dismissButton();
    const ring = button.querySelector('[data-slot="toast-countdown"]')!;
    const toast = button.closest("[data-position]")!;
    expect(ring.getAnimations()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    toast.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    expect(ring.getAnimations()[0]?.playState).toBe("paused");
    await vi.advanceTimersByTimeAsync(6000);
    button.focus();
    toast.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    await vi.advanceTimersByTimeAsync(6000);
    host.querySelector("button")!.focus();
    await vi.advanceTimersByTimeAsync(3499);
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("pauses while a toast control has focus and resumes the remaining visible time", async () => {
    const onClose = vi.fn();
    addTimedToast(onClose);
    await vi.advanceTimersByTimeAsync(400);
    dismissButton().focus();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onClose).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>("button")!.focus();
    await vi.advanceTimersByTimeAsync(599);
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not restart a hidden thread's timer from a queued focus event", async () => {
    const onClose = vi.fn();
    addTimedToast(onClose);
    dismissButton().focus();
    await Promise.resolve();

    // Focusing navigation and changing route can happen in the same event.
    host.querySelector<HTMLButtonElement>("button")!.focus();
    route.threadId = "another-thread";
    renderToasts();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onClose).not.toHaveBeenCalled();

    route.threadId = "toast-thread";
    renderToasts();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the dismiss control accessible while focused and runs its callback once", async () => {
    const onClose = vi.fn();
    flushSync(() => toastManager.add({ title: "Notice", timeout: 0, data: { onClose } }));
    const button = dismissButton();
    flushSync(() => button.focus());
    expect(button.getAttribute("aria-hidden")).not.toBe("true");
    flushSync(() => button.click());
    await Promise.resolve();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("waits for archive undo, then clears focus before closing", async () => {
    let finishUndo!: (restored: boolean) => void;
    const onClose = vi.fn();
    const onNoUndo = vi.fn();
    flushSync(() =>
      toastManager.add({
        timeout: 0,
        onClose,
        data: {
          dismissAfterVisibleMs: 1_000,
          archiveUndo: {
            onUndo: () =>
              new Promise<boolean>((resolve) => {
                finishUndo = resolve;
              }),
            onViewArchived: () => {},
            onNoUndo,
          },
        },
      }),
    );
    const undo = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Undo",
    )!;
    flushSync(() => {
      undo.focus();
      undo.click();
    });
    expect(dismissButton().disabled).toBe(true);
    dismissButton().click();
    expect(onNoUndo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onClose).not.toHaveBeenCalled();
    finishUndo(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onNoUndo).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(undo);
  });

  it("starts archive cleanup only after the Undo toast's visible lifetime", async () => {
    const onNoUndo = vi.fn();
    flushSync(() =>
      toastManager.add({
        timeout: 0,
        data: {
          dismissAfterVisibleMs: 1_000,
          archiveUndo: { onUndo: () => true, onViewArchived: () => {}, onNoUndo },
        },
      }),
    );
    dismissButton().focus();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onNoUndo).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('button[data-testid="outside"]')!.focus();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onNoUndo).toHaveBeenCalledOnce();
  });
});

describe("collapsed top-center stack", () => {
  it("hides toasts behind the front one so wider ones do not peek out", () => {
    flushSync(() =>
      toastManager.add({ title: "A much longer older notification title", timeout: 0 }),
    );
    flushSync(() => toastManager.add({ title: "Newer", timeout: 0 }));
    const [front, behind] = Array.from(
      document.querySelectorAll<HTMLElement>('[data-slot="toast-viewport"] > [data-position]'),
    );
    expect(front!.textContent).toContain("Newer");
    expect(getComputedStyle(front!).pointerEvents).not.toBe("none");
    expect(behind!.textContent).toContain("older notification");
    expect(getComputedStyle(behind!).pointerEvents).toBe("none");
  });
});
