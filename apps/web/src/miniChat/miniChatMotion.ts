/** The curves the app already uses for sheets and for labels that arrive (index.css). */
export const EASE_SHEET = "cubic-bezier(0.32, 0.72, 0, 1)";
export const EASE_ARRIVE = "cubic-bezier(0.22, 1, 0.36, 1)";

export const OPEN_CHAT_MS = 380;
export const CLOSE_CHAT_MS = 240;
export const RESIZE_LINE_MS = 180;
export const LEAVE_MS = 130;
export const TO_EDGE_MS = 170;
export const FROM_EDGE_MS = 240;

const LINE_RADIUS = 24;
/** How far the card's composer sits in from the card, which the line's does not. */
const CARD_INSET = 12;
const LINE = { width: 420, height: 44, markLeft: 10, markTop: 10, markSize: 24 } as const;

/** Where the line's parts were in its window, in CSS pixels. */
export interface LineGeometry {
  /** How far down the open window the line sits. */
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly editor: { readonly left: number; readonly top: number };
  readonly actionsRight: number;
  readonly mark: { readonly left: number; readonly top: number; readonly size: number };
}

const COLUMN = "[data-chat-composer-column]";
const EDITOR = `${COLUMN} [data-lexical-editor]`;
const LEADING = `${COLUMN} [data-chat-composer-leading]`;
const ACTIONS = `${COLUMN} [data-chat-composer-actions="right"]`;
const MARK = "[data-quick-chat-mark]";
const CONTROLS = "[data-mini-chat-controls]";
/** What the card shows and the line does not: it fades, and nothing else about it moves. */
const FADES = [
  `${CONTROLS} [data-mini-chat-fades]`,
  ".thread",
  ".scroll-edge-fade",
  "[data-chat-column-banner]",
  "[data-empty-chat-backdrop]",
  "[data-empty-chat-backdrop-quiet]",
].join();

export function prefersReducedMotion(view: Window): boolean {
  return view.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function measureLine(body: HTMLElement): Omit<LineGeometry, "top"> | null {
  const rect = (selector: string) => body.querySelector(selector)?.getBoundingClientRect();
  const column = rect(COLUMN);
  const editor = rect(EDITOR);
  const actions = rect(ACTIONS);
  const mark = rect(`${COLUMN} ${MARK}`);
  if (!column || !editor || !actions || !mark) return null;
  return {
    width: column.width,
    height: column.height,
    editor: { left: editor.left, top: editor.top },
    actionsRight: actions.right,
    mark: { left: mark.left, top: mark.top, size: mark.width },
  };
}

/**
 * One move between the line and the card it opens into, over a card that is already laid out:
 * the outline stretches, the composer rides its lower edge, the mark glides to the name, and
 * the chat behind them fades.
 */
export function moveBetweenLineAndCard(
  body: HTMLElement,
  line: LineGeometry | null,
  opens: boolean,
): Animation[] {
  const view = body.ownerDocument.defaultView;
  const box = body.querySelector<HTMLElement>("[data-mini-chat]");
  if (!view || !box) return [];
  const duration = opens ? OPEN_CHAT_MS : CLOSE_CHAT_MS;
  const animations: Animation[] = [];
  const play = (
    element: Element | null,
    atLine: Keyframe,
    atCard: Keyframe,
    options: KeyframeAnimationOptions = {},
  ) => {
    if (!element) return;
    animations.push(
      element.animate(opens ? [atLine, atCard] : [atCard, atLine], {
        duration,
        easing: EASE_SHEET,
        fill: "both",
        ...options,
      }),
    );
  };
  const fades = (options: KeyframeAnimationOptions) => {
    for (const element of body.querySelectorAll(FADES)) {
      play(element, { opacity: 0 }, { opacity: 1 }, { easing: "ease-out", ...options });
    }
  };
  if (prefersReducedMotion(view)) {
    fades({ duration: 150 });
    return animations;
  }

  const width = Math.min(line?.width ?? LINE.width, view.innerWidth);
  const height = line?.height ?? LINE.height;
  const top = Math.min(line?.top ?? 0, view.innerHeight - height);
  const side = (view.innerWidth - width) / 2;
  const bottom = view.innerHeight - top - height;
  play(
    box,
    { clipPath: `inset(${top}px ${side}px ${bottom}px ${side}px round ${LINE_RADIUS}px)` },
    { clipPath: `inset(0px 0px 0px 0px round ${LINE_RADIUS}px)` },
  );
  play(
    box,
    { top: `${top}px`, right: `${side}px`, bottom: `${bottom}px`, left: `${side}px` },
    { top: "0px", right: "0px", bottom: "0px", left: "0px" },
    { pseudoElement: "::after" },
  );

  const editor = body.querySelector(EDITOR);
  const at = editor?.getBoundingClientRect();
  if (at) {
    const down = top + (line?.editor.top ?? (height - at.height) / 2) - at.top;
    play(
      body.querySelector(COLUMN),
      { transform: `translateY(${down}px)` },
      { transform: "translateY(0px)" },
    );
    const left = line ? side + line.editor.left - at.left : side - CARD_INSET;
    play(editor, { transform: `translateX(${left}px)` }, { transform: "translateX(0px)" });
  }
  const actions = body.querySelector(ACTIONS);
  if (actions) {
    const right = line
      ? side + line.actionsRight - actions.getBoundingClientRect().right
      : CARD_INSET - side;
    play(actions, { transform: `translateX(${right}px)` }, { transform: "translateX(0px)" });
  }
  play(
    body.querySelector("[data-chat-composer-surface]"),
    { "--mini-chat-raise": "0%" },
    { "--mini-chat-raise": view.getComputedStyle(box).getPropertyValue("--mini-chat-raise") },
  );

  const name = body.querySelector(`${CONTROLS} [data-quick-chat-switch]`);
  const mark = name?.querySelector(MARK);
  if (name && mark) {
    // It takes its background as the mark reaches it, not before.
    const { backgroundColor } = view.getComputedStyle(name);
    play(name, { backgroundColor: "transparent" }, { backgroundColor });
    const to = mark.getBoundingClientRect();
    const from = line?.mark ?? { left: LINE.markLeft, top: LINE.markTop, size: LINE.markSize };
    const x = side + from.left - to.left;
    const y = top + from.top - to.top;
    play(
      mark,
      {
        transform: `translate(${x}px, ${y}px) scale(${from.size / to.width})`,
        transformOrigin: "0 0",
      },
      { transform: "translate(0px, 0px) scale(1)", transformOrigin: "0 0" },
    );
  }
  play(body.querySelector(LEADING), { opacity: 0 }, { opacity: 1 }, { easing: "ease-out" });
  fades(opens ? { duration: 260, delay: 90 } : { duration: 110 });
  return animations;
}

/** Pressing answers at once; the app's own transition list keeps hover colors. */
export const MINI_CHAT_PRESS_CLASS =
  "transition-[scale,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100";

function moveCard(
  body: HTMLElement,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | null {
  const view = body.ownerDocument.defaultView;
  const box = body.querySelector("[data-mini-chat]");
  if (!view || !box) return null;
  window.desktopBridge?.miniChat?.outlineMoves?.(Number(options.duration));
  const still = prefersReducedMotion(view);
  return box.animate(still ? frames.map(({ opacity = 1 }) => ({ opacity })) : frames, options);
}

const settled = (animation: Animation | null) =>
  animation ? animation.finished.catch(() => undefined) : Promise.resolve();

export async function leaveCard(body: HTMLElement): Promise<void> {
  await settled(
    moveCard(
      body,
      [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(0.98)" },
      ],
      { duration: LEAVE_MS, easing: "ease-out", fill: "forwards" },
    ),
  );
}

/** Toward the edge it is about to sit at: main puts it at the nearer one. */
function towardEdge(view: Window): string {
  const { availLeft = 0 } = view.screen as Screen & { availLeft?: number };
  const middle = view.screenX + view.innerWidth / 2;
  return middle < availLeft + view.screen.availWidth / 2 ? "-20px" : "20px";
}

/** Resolves once it is out of sight; call the result when the window is hidden. */
export async function leaveForEdge(body: HTMLElement): Promise<() => void> {
  const x = towardEdge(body.ownerDocument.defaultView ?? window);
  const leaving = moveCard(
    body,
    [
      { opacity: 1, transform: "translateX(0px)" },
      { opacity: 0, transform: `translateX(${x})` },
    ],
    { duration: TO_EDGE_MS, easing: EASE_ARRIVE, fill: "forwards" },
  );
  await settled(leaving);
  return () => leaving?.cancel();
}

export function arriveFromEdge(body: HTMLElement): void {
  const x = towardEdge(body.ownerDocument.defaultView ?? window);
  moveCard(
    body,
    [
      { opacity: 0, transform: `translateX(${x})` },
      { opacity: 1, transform: "translateX(0px)" },
    ],
    { duration: FROM_EDGE_MS, easing: EASE_ARRIVE },
  );
}
