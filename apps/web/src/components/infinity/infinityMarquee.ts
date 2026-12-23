import {
  activeInfinityDesktop,
  infinityPanesInMarquee,
  screenToInfinityWorld,
} from "~/infinity.logic";
import {
  previewInfinitySelection,
  selectInfinityPanes,
  useInfinitySelectionStore,
} from "~/infinitySelection";
import { useInfinityStore } from "~/infinityStore";
import { cancelOnEscape, DRAG_SLOP_PX, followPointer } from "./followPointer";
import type { InfinityCameraApi } from "./useInfinityCamera";

/** The look of a dragged pane's drop placeholder. */
const MARQUEE_CLASS_NAME =
  "pointer-events-none absolute top-0 left-0 z-20 bg-info/18 ring-1 ring-info/65 ring-inset";

/**
 * Draws a marquee from a press on the empty canvas: the panes it touches join the selection as
 * it grows, and the release keeps them. Esc, a lost pointer or the returned function bring the
 * earlier selection back.
 */
export function startInfinityMarquee({
  viewport,
  press,
  camera,
  onEnd,
}: {
  viewport: HTMLElement;
  press: { readonly pointerId: number; readonly clientX: number; readonly clientY: number };
  camera: InfinityCameraApi;
  onEnd: () => void;
}): () => void {
  // A glide under way ends where it is: the marquee starts from a camera at rest.
  camera.settle();
  camera.setPanning(true);
  const bounds = viewport.getBoundingClientRect();
  const worldPoint = (at: { readonly clientX: number; readonly clientY: number }) =>
    screenToInfinityWorld(camera.live.get(), at.clientX - bounds.left, at.clientY - bounds.top);
  const from = worldPoint(press);
  const before = useInfinitySelectionStore.getState().paneIds;
  let selected = before;
  let box: HTMLElement | null = null;

  const move = (event: PointerEvent) => {
    if (!box) {
      const travel = Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY);
      if (travel < DRAG_SLOP_PX) return;
      box = document.createElement("div");
      box.className = MARQUEE_CLASS_NAME;
      box.dataset.infinityMarquee = "";
      viewport.append(box);
    }
    const to = worldPoint(event);
    const view = camera.live.get();
    const left = view.x + Math.min(from.x, to.x) * view.zoom;
    const top = view.y + Math.min(from.y, to.y) * view.zoom;
    box.style.transform = `translate(${left}px, ${top}px)`;
    box.style.width = `${Math.abs(to.x - from.x) * view.zoom}px`;
    box.style.height = `${Math.abs(to.y - from.y) * view.zoom}px`;
    const { panes } = activeInfinityDesktop(useInfinityStore.getState());
    selected = new Set([...before, ...infinityPanesInMarquee(panes, from, to)]);
    previewInfinitySelection(selected);
  };
  const finish = (keep: boolean) => {
    stopFollowing();
    stopEscape();
    camera.setPanning(false);
    onEnd();
    if (!box) return;
    box.remove();
    if (keep) selectInfinityPanes(selected);
    else previewInfinitySelection(before);
  };
  const stopFollowing = followPointer(viewport, press.pointerId, { move, end: finish });
  const stopEscape = cancelOnEscape(
    () => box !== null,
    () => finish(false),
  );
  return () => finish(false);
}
