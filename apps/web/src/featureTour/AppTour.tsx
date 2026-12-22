import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";

import { useAnnouncementSheetSlot } from "~/components/announcementSheetSlot";
import { DialogHeroBand } from "~/components/DialogHeroBand";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPortal, DialogTitle } from "~/components/ui/dialog";
import { useTranslation } from "~/i18n";
import { XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { AppTourPreview } from "./AppTourPreview";
import { APP_TOUR_ANCHOR_ATTRIBUTE, type AppTourStep } from "./content";
import { placeTourCard, resolveTourSteps, type TourRect } from "./logic";

const CARD_WIDTH = 340;
const CARD_HEIGHT_ESTIMATE = 330;
const VIEWPORT_MARGIN = 12;
const SPOTLIGHT_PADDING = 5;
const CARET_SIZE = 10;
const CARD_BAND_HEIGHT = 144;
const GLIDE_CLASS_NAME = "duration-[420ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]";

/** A collapsed sidebar stays laid out, slid off canvas or under the rail, so the anchor's center must be in the window and hit the control. */
function findVisibleAnchor(anchor: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>(
    `[${APP_TOUR_ANCHOR_ATTRIBUTE}="${anchor}"]`,
  )) {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit && element.contains(hit)) return element;
  }
  return null;
}

function sameRect(a: TourRect | null, b: TourRect | null) {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.left === b.left &&
      a.top === b.top &&
      a.width === b.width &&
      a.height === b.height)
  );
}

function useAnchorRect(element: HTMLElement | null): TourRect | null {
  const [measured, setMeasured] = useState<{ element: HTMLElement; rect: TourRect } | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      if (!element.isConnected) return;
      const box = element.getBoundingClientRect();
      const rect = { left: box.left, top: box.top, width: box.width, height: box.height };
      setMeasured((previous) =>
        previous?.element === element && sameRect(previous.rect, rect)
          ? previous
          : { element, rect },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(document.documentElement);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [element]);
  return element && measured?.element === element ? measured.rect : null;
}

function useViewport() {
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return viewport;
}

interface AppTourProps {
  open: boolean;
  steps: readonly AppTourStep[];
  onDismiss: () => void;
  /** Runs instead of `onDismiss` for the last step's button and for a press on the ringed control. */
  finish?: { readonly label: string; readonly run: () => void };
}

export function AppTour({ open: wantsOpen, steps, onDismiss, finish }: AppTourProps) {
  const { t } = useTranslation();
  const { open } = useAnnouncementSheetSlot(wantsOpen, true);
  const [entries, setEntries] = useState<ReadonlyArray<{ step: AppTourStep; anchored: boolean }>>(
    [],
  );
  const [anchors, setAnchors] = useState<ReadonlyMap<string, HTMLElement>>(() => new Map());
  const [index, setIndex] = useState(0);
  const [resolved, setResolved] = useState(false);
  useEffect(() => {
    if (!open) return;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        const found = new Map<string, HTMLElement>();
        for (const step of steps) {
          const element = findVisibleAnchor(step.anchor);
          if (element) found.set(step.anchor, element);
        }
        setAnchors(found);
        setEntries(resolveTourSteps(steps, (anchor) => found.has(anchor)));
        setIndex(0);
        setResolved(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      setResolved(false);
    };
  }, [open, steps]);

  const entry = entries[Math.min(index, entries.length - 1)];
  const showing = open && resolved && entry !== undefined;
  const anchorRect = useAnchorRect(
    showing && entry.anchored ? (anchors.get(entry.step.anchor) ?? null) : null,
  );
  const viewport = useViewport();

  const cardRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(CARD_HEIGHT_ESTIMATE);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!showing || !card) return;
    const measure = () => setCardHeight(card.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [showing, entry]);
  const [glide, setGlide] = useState(false);
  useEffect(() => {
    if (!showing) return;
    const frame = window.requestAnimationFrame(() => setGlide(true));
    return () => {
      window.cancelAnimationFrame(frame);
      setGlide(false);
    };
  }, [showing]);

  const cardWidth = Math.min(CARD_WIDTH, viewport.width - VIEWPORT_MARGIN * 2);
  const spotlight = anchorRect
    ? {
        left: anchorRect.left - SPOTLIGHT_PADDING,
        top: anchorRect.top - SPOTLIGHT_PADDING,
        width: anchorRect.width + SPOTLIGHT_PADDING * 2,
        height: anchorRect.height + SPOTLIGHT_PADDING * 2,
      }
    : null;
  const placement = placeTourCard({
    anchor: spotlight,
    card: { width: cardWidth, height: cardHeight },
    viewport,
    margin: VIEWPORT_MARGIN,
  });

  const total = entries.length;
  const last = index >= total - 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(total - 1, next)));
  const advance = () => (last ? (finish?.run ?? onDismiss)() : go(index + 1));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      go(index + (event.key === "ArrowRight" ? 1 : -1));
    } else if (event.key === "Enter" && event.target === focusRef.current) {
      event.preventDefault();
      advance();
    }
  };

  return (
    <Dialog
      open={showing}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDismiss();
      }}
    >
      <DialogPortal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none">
          {spotlight ? (
            <span
              onClick={finish?.run}
              data-tour-spotlight=""
              className={cn(
                "absolute rounded-[12px] motion-reduce:transition-none",
                finish && "cursor-pointer",
                glide && cn("transition-[left,top,width,height]", GLIDE_CLASS_NAME),
              )}
              style={{
                ...spotlight,
                boxShadow: "0 0 0 2px var(--color-sky-500), 0 0 0 9999px rgb(0 0 0 / 0.5)",
              }}
            >
              <span className="scene-halo absolute -inset-1.5 rounded-[15px] border-2 border-sky-400" />
            </span>
          ) : (
            <span className="absolute inset-0 bg-black/50" />
          )}
        </DialogPrimitive.Backdrop>
        {entry ? (
          <DialogPrimitive.Popup
            ref={cardRef}
            data-feature-tour=""
            data-tour-side={placement.side}
            initialFocus={focusRef}
            onKeyDown={onKeyDown}
            className={cn(
              "fixed z-50 rounded-[20px] text-[var(--color-text-foreground)] outline-none",
              "shadow-[0_28px_60px_-20px_rgba(0,0,0,0.45)] dark:shadow-[0_28px_60px_-16px_rgba(0,0,0,0.8)]",
              "transition-[opacity,scale] duration-200 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 motion-reduce:transition-none",
              glide && cn("transition-[opacity,scale,left,top]", GLIDE_CLASS_NAME),
            )}
            style={{ left: placement.left, top: placement.top, width: cardWidth }}
          >
            {placement.caret !== null ? (
              <Caret
                side={placement.side}
                offset={placement.caret}
                onBand={
                  (placement.side === "right" || placement.side === "left") &&
                  placement.caret < CARD_BAND_HEIGHT
                }
              />
            ) : null}
            <div
              ref={focusRef}
              tabIndex={-1}
              className="relative flex max-h-[calc(100dvh-24px)] flex-col overflow-y-auto rounded-[20px] border border-[color:var(--color-border-light)] bg-popover outline-none"
            >
              <DialogHeroBand className="h-auto min-h-36 py-5">
                <AppTourPreview key={entry.step.id} step={entry.step.id} />
              </DialogHeroBand>
              <DialogPrimitive.Close
                aria-label={t("onboarding:appTourClose")}
                className="absolute end-2.5 top-2.5 bg-popover/80 backdrop-blur-sm"
                render={<Button size="icon-sm" variant="ghost" />}
              >
                <XIcon />
              </DialogPrimitive.Close>

              <p aria-live="polite" aria-atomic="true" className="sr-only">
                {t("onboarding:appTourStepOf", { current: index + 1, total })}
                {": "}
                {t(entry.step.titleKey)}
              </p>
              <div
                key={entry.step.id}
                className="sidebar-surface-enter flex flex-col gap-1 px-5 pt-4"
              >
                <span className="text-ui-xs font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                  {t("onboarding:appTourStepOf", { current: index + 1, total })}
                  {" · "}
                  {t(entry.step.placeKey)}
                </span>
                <DialogTitle className="text-[17px] leading-snug tracking-[-0.01em]">
                  {t(entry.step.titleKey)}
                </DialogTitle>
                <DialogDescription className="text-ui leading-normal">
                  {t(entry.step.descriptionKey)}
                </DialogDescription>
              </div>

              <div className="flex items-center gap-1.5 px-5 pt-4 pb-4">
                <nav aria-label={t("onboarding:appTourSteps")} className="-ms-1.5 me-auto flex">
                  {entries.map((item, position) => (
                    <button
                      key={item.step.id}
                      type="button"
                      aria-label={t("onboarding:show", { value0: t(item.step.titleKey) })}
                      aria-current={position === index ? "step" : undefined}
                      onClick={() => go(position)}
                      className="flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span
                        className={cn(
                          "h-1.5 rounded-full transition-[width,background-color] duration-200 motion-reduce:transition-none",
                          position === index ? "w-4 bg-foreground" : "w-1.5 bg-muted-foreground/30",
                        )}
                      />
                    </button>
                  ))}
                </nav>
                {index > 0 ? (
                  <Button size="sm" variant="secondary" onClick={() => go(index - 1)}>
                    {t("common:app_back")}
                  </Button>
                ) : null}
                <Button size="sm" onClick={advance}>
                  {last
                    ? (finish?.label ?? t("onboarding:appTourDone"))
                    : t("onboarding:common_next")}
                </Button>
              </div>
            </div>
          </DialogPrimitive.Popup>
        ) : null}
      </DialogPortal>
    </Dialog>
  );
}

function Caret(props: {
  side: "right" | "bottom" | "left" | "top" | "center";
  offset: number;
  onBand: boolean;
}) {
  const half = CARET_SIZE / 2;
  const style: CSSProperties =
    props.side === "right"
      ? { left: -half, top: props.offset - half }
      : props.side === "left"
        ? { right: -half, top: props.offset - half }
        : props.side === "bottom"
          ? { top: -half, left: props.offset - half }
          : { bottom: -half, left: props.offset - half };
  return (
    <span
      aria-hidden
      className="absolute rotate-45 overflow-hidden rounded-[2px] border border-[color:var(--color-border-light)] bg-popover"
      style={{ ...style, width: CARET_SIZE, height: CARET_SIZE }}
    >
      {props.onBand || props.side === "bottom" ? (
        <span className="absolute inset-0 bg-muted/60" />
      ) : null}
    </span>
  );
}
