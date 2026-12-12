import { ThreadId } from "@synara/contracts";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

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

const TIMED_TOAST_DATA = {
  threadId: ThreadId.makeUnsafe("toast-thread"),
  dismissAfterVisibleMs: 1_000,
};

function stubAnimationFrames() {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  return () => frames.splice(0).forEach((frame) => frame(0));
}

function addTimedToast(onClose: () => void, showCountdown = false) {
  flushSync(() =>
    toastManager.add({
      title: "Thread notice",
      timeout: 0,
      onClose,
      data: { ...TIMED_TOAST_DATA, showCountdown },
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

beforeEach(async () => {
  route.threadId = "toast-thread";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  renderToasts();
  // The real pointer outlives a case, so park it before each one starts.
  await userEvent.unhover(document.body);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("toast focus and visible lifetime", () => {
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

  it("holds the visible lifetime while the pointer is over the toast", async () => {
    const onClose = vi.fn();
    addTimedToast(onClose, true);
    const toast = dismissButton().closest<HTMLElement>("[data-position]")!;
    const ring = toast.querySelector<SVGElement>('[data-slot="toast-countdown"]')!;
    const centerX = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.x + box.width / 2;
    };
    expect(getComputedStyle(ring).animationName).toBe("toast-countdown");
    expect(getComputedStyle(ring).animationDuration).toBe("1s");
    expect(Math.abs(centerX(ring) - centerX(dismissButton()))).toBeLessThan(1.5);
    toast.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", bubbles: true }));
    expect(getComputedStyle(ring).animationPlayState).toBe("paused");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).not.toHaveBeenCalled();

    host
      .querySelector<HTMLButtonElement>('button[data-testid="outside"]')!
      .dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", bubbles: true }));
    expect(getComputedStyle(ring).animationPlayState).toBe("running");
    // A tap must not re-hold it: touch has no pointer to leave with.
    toast.dispatchEvent(new PointerEvent("pointermove", { pointerType: "touch", bubbles: true }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps counting for a toast that did not ask to pause", async () => {
    const onClose = vi.fn();
    addTimedToast(onClose);
    expect(document.querySelector('[data-slot="toast-countdown"]')).toBeNull();
    dismissButton().dispatchEvent(
      new PointerEvent("pointermove", { pointerType: "mouse", bubbles: true }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("holds the ring with the timer while the window is unfocused", async () => {
    const runFirstFrame = stubAnimationFrames();
    const onClose = vi.fn();
    addTimedToast(onClose, true);
    const ring = document.querySelector<SVGElement>('[data-slot="toast-countdown"]');
    expect(ring).not.toBeNull();
    runFirstFrame();
    // The ring mounts paused, so a paused reading alone proves nothing: the
    // countdown has to run first, and only then be held by the timer.
    expect(getComputedStyle(ring!).animationName).toBe("toast-countdown");
    expect(getComputedStyle(ring!).animationPlayState).toBe("running");

    vi.mocked(document.hasFocus).mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(getComputedStyle(ring!).animationPlayState).toBe("paused");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still expires an ordinary toast that mounts under a resting pointer", async () => {
    const onClose = vi.fn();
    const onClick = vi.fn();
    const runFirstFrame = stubAnimationFrames();
    flushSync(() =>
      toastManager.add({
        title: "Thread notice",
        timeout: 0,
        onClose,
        actionProps: { children: "Review", onClick },
        data: TIMED_TOAST_DATA,
      }),
    );
    await userEvent.hover(dismissButton());
    runFirstFrame();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("holds a hovered countdown toast, then spends only its remaining time", async () => {
    const onClose = vi.fn();
    const runFirstFrame = stubAnimationFrames();
    addTimedToast(onClose, true);
    await vi.advanceTimersByTimeAsync(300);
    // A real hover emits pointermove, so this case runs the document listener;
    // the first-frame seed is covered by the case below.
    await userEvent.hover(dismissButton());
    runFirstFrame();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.hover(host.querySelector<HTMLButtonElement>('button[data-testid="outside"]')!);
    await vi.advanceTimersByTimeAsync(699);
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("seeds a countdown toast from a pointer already resting on it", async () => {
    const realMatches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ":hover" ? true : realMatches.call(this, selector);
    });
    const onClose = vi.fn();
    const runFirstFrame = stubAnimationFrames();
    addTimedToast(onClose, true);
    runFirstFrame();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).not.toHaveBeenCalled();

    vi.mocked(Element.prototype.matches).mockRestore();
    await userEvent.hover(host.querySelector<HTMLButtonElement>('button[data-testid="outside"]')!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not spend a countdown toast's seconds while another toast covers it", async () => {
    const onClose = vi.fn();
    addTimedToast(onClose, true);
    const covering = flushSync(() => toastManager.add({ title: "Newer notice", timeout: 0 }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onClose).not.toHaveBeenCalled();

    toastManager.close(covering);
    await vi.advanceTimersByTimeAsync(1_000);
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
