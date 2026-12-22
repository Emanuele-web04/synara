import { stepSpring, type SpringConfig } from "~/lib/spring";

/** The slide's spring: the camera's (critically damped, no overshoot). */
export const INFINITY_DESKTOP_SLIDE_SPRING: SpringConfig = { response: 0.36, dampingFraction: 1 };
/** Reduce Motion's crossfade. */
const CROSSFADE_MS = 180;

let nextVelocity = 0;

/** The px per second (of content movement) the next desktop slide starts with. */
export function setNextInfinityDesktopSlideVelocity(velocity: number): void {
  nextVelocity = velocity;
}

/** Reads and clears it: one switch uses it. */
export function takeNextInfinityDesktopSlideVelocity(): number {
  const velocity = nextVelocity;
  nextVelocity = 0;
  return velocity;
}

function stripSnapshotElementAttributes(element: Element): void {
  const attrs = element.attributes;
  for (let index = attrs.length - 1; index >= 0; index -= 1) {
    const name = attrs[index]!.name;
    if (name === "id" || name === "data-testid" || name.startsWith("data-infinity-")) {
      element.removeAttribute(name);
    }
  }
}

function intersectsRect(a: DOMRect, b: DOMRect): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

/**
 * A still copy of the desktop layer as it shows now, for the outgoing side of the slide: no
 * ids, pane markers or test ids (nothing finds it as a pane), inert and hidden from
 * assistive technology. Skips cloning off-screen overscan panes to keep the switch cheap.
 */
export function snapshotInfinityDesktopLayer(
  layer: HTMLElement,
  viewportRect: DOMRect | null,
): HTMLElement {
  const selector = '[data-chat-scroll-container="true"]';
  const offsets: number[] = [];
  const copy = layer.cloneNode(false) as HTMLElement;
  for (const child of layer.children) {
    if (child.hasAttribute("data-infinity-world")) {
      const worldCopy = child.cloneNode(false) as HTMLElement;
      for (const worldChild of child.children) {
        if (
          viewportRect &&
          worldChild.hasAttribute("data-infinity-pane") &&
          !intersectsRect(worldChild.getBoundingClientRect(), viewportRect)
        ) {
          continue;
        }
        for (const scroller of worldChild.querySelectorAll(selector))
          offsets.push(scroller.scrollTop);
        worldCopy.appendChild(worldChild.cloneNode(true));
      }
      copy.appendChild(worldCopy);
      continue;
    }
    copy.appendChild(child.cloneNode(true));
  }
  // An outgoing copy must never start another embedded browsing session.
  for (const frame of copy.querySelectorAll("iframe, webview")) frame.remove();
  stripSnapshotElementAttributes(copy);
  const walker = copy.ownerDocument.createTreeWalker(copy, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    stripSnapshotElementAttributes(node as Element);
  }
  copy.setAttribute("data-infinity-desktop-snapshot", "");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.style.pointerEvents = "none";
  layer.before(copy);
  // Cloned scroll containers only accept their original offsets once attached.
  if (offsets.some(Boolean)) {
    copy.querySelectorAll(selector).forEach((node, index) => {
      node.scrollTop = offsets[index] ?? 0;
    });
  }
  return copy;
}

/**
 * Slides `incoming` in from `direction`'s side (1: the next desktop, entering from the right)
 * while `outgoing` leaves the other way, over `width` px; then removes `outgoing` and clears
 * the transforms. Returns a stop function (it lands at once).
 */
export function runInfinityDesktopSlide(input: {
  readonly incoming: HTMLElement;
  readonly outgoing: HTMLElement;
  readonly direction: 1 | -1;
  readonly width: number;
  /** Content px per second toward the slide's end (a swipe's release velocity). */
  readonly velocity: number;
  readonly reducedMotion: boolean;
  readonly onFinish: () => void;
}): () => void {
  const { incoming, outgoing, direction, width } = input;
  const done = () => {
    outgoing.remove();
    incoming.style.transform = "";
    incoming.style.opacity = "";
    incoming.style.willChange = "";
    input.onFinish();
  };
  if (input.reducedMotion || width <= 0) {
    const fade = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: CROSSFADE_MS,
      easing: "ease-out",
    });
    const enter = incoming.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: CROSSFADE_MS,
      easing: "ease-out",
    });
    fade.onfinish = done;
    return () => {
      enter.cancel();
      fade.cancel();
      done();
    };
  }
  outgoing.style.willChange = "transform";
  incoming.style.willChange = "transform";
  // Progress 0 (the old desktop in place) to 1 (the new one in place), in units of `width`.
  let progress = 0;
  // The content moves against `direction` (the next desktop comes in from the right).
  let speed = Math.max(0, (-input.velocity * direction) / width);
  let last = performance.now();
  let frame = 0;
  const place = () => {
    const offset = progress * width * direction;
    outgoing.style.transform = `translateX(${-offset}px)`;
    incoming.style.transform = `translateX(${direction * width - offset}px)`;
  };
  const step = (now: number) => {
    const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000));
    last = now;
    const next = stepSpring(progress, speed, 1, INFINITY_DESKTOP_SLIDE_SPRING, dt);
    progress = Math.min(1, next.value);
    speed = next.velocity;
    if (Math.abs(1 - progress) < 0.5 / width && Math.abs(speed) < 0.01) {
      done();
      frame = 0;
      return;
    }
    place();
    frame = requestAnimationFrame(step);
  };
  place();
  frame = requestAnimationFrame(step);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    done();
  };
}
