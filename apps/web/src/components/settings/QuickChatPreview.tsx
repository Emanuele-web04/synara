import type { Mate } from "@synara/contracts";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { MateFace } from "~/components/mates/MateFace";
import "~/components/mates/kit/holobot.css";
import { bubbleColors } from "~/components/mates/thread/bubbleInk";
import { IconButton } from "~/components/ui/icon-button";
import { Keycap } from "~/components/ui/keycap";
import { useInViewport } from "~/hooks/useInViewport";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { CentralIcon } from "~/lib/central-icons";
import { ArrowUpIcon, NewThreadIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { EASE_SHEET, prefersReducedMotion } from "~/miniChat/miniChatMotion";
import { QUICK_CHAT_NEUTRAL_ACCENT } from "~/miniChat/quickChatRecipients";
import { FitStage } from "~/onboarding/stage/FitStage";
import {
  CHAT_WINDOW,
  CHIP,
  FILM_RECIPIENTS,
  type FilmChapterId,
  MESSAGE,
  messageTop,
  OUTLINE,
  PILL,
  quickChatFilm,
  type QuickChatFilm,
  STAGE,
  VAULT_WINDOW,
} from "./quickChatFilm";

const CHAPTER_LABELS: Record<FilmChapterId, string> = {
  open: "settings:quickChatFilmOpen",
  switch: "settings:quickChatFilmSwitch",
  point: "settings:quickChatFilmPoint",
  ask: "settings:quickChatFilmAsk",
  private: "settings:quickChatFilmPrivate",
};

const SAMPLE_CHANNEL = "# website";
const MESSAGES = [
  { name: "Priya", color: "#8b5cf6", text: "settings:quickChatFilmMessage1" },
  { name: "Maya", color: "#0e8f8a", text: "settings:quickChatFilmMessage2" },
  { name: "Leo", color: "#c2553b", text: "settings:quickChatFilmMessage3" },
] as const;
const VAULT_ROWS = [62, 46, 71, 54] as const;

const WINDOW_CLASS =
  "absolute overflow-hidden rounded-[11px] border border-border bg-popover shadow-[0_1px_2px_rgb(0_0_0/0.06),0_18px_38px_-14px_rgb(0_0_0/0.4)]";
const LIT_CLASS =
  "rounded-lg border-[1.5px] border-(--film-accent) bg-[color-mix(in_srgb,var(--film-accent)_16%,transparent)]";

/** Moves every part from one clock, so any moment can be shown at once. */
class FilmPlayer {
  #parts: Animation[] = [];
  #seconds = 1;

  load(root: HTMLElement, film: QuickChatFilm): () => void {
    this.#seconds = film.seconds;
    this.#parts = Object.entries(film.tracks).flatMap(([selector, frames]) =>
      [...root.querySelectorAll(selector)].map((element) => {
        const part = element.animate(frames, {
          duration: film.seconds * 1_000,
          iterations: Infinity,
          fill: "both",
        });
        part.pause();
        return part;
      }),
    );
    return () => {
      for (const part of this.#parts) part.cancel();
      this.#parts = [];
    };
  }

  get second(): number {
    return (Number(this.#parts[0]?.currentTime ?? 0) / 1_000) % this.#seconds;
  }

  seek(second: number): void {
    for (const part of this.#parts) part.currentTime = second * 1_000;
  }

  run(running: boolean): void {
    for (const part of this.#parts) {
      if (running) part.play();
      else part.pause();
    }
  }
}

interface Recipient {
  readonly id: string;
  readonly name: string;
  readonly accent: string | null;
  readonly face: ReactNode;
}

/**
 * How quick chat works, with the user's own shortcut and Mates. A setting plays its part of it
 * (`chapter`), and the mouse can take over to try pointing.
 */
export function QuickChatPreview({
  keys,
  mates,
  chapter,
}: {
  keys: readonly string[];
  mates: readonly Mate[];
  chapter: FilmChapterId | null;
}) {
  const { t } = useTranslation();
  const recipients: Recipient[] =
    mates.length > 0
      ? mates.slice(0, FILM_RECIPIENTS).map((mate) => ({
          id: mate.id,
          name: mate.name,
          accent: mate.kind === "main" ? null : mate.mascot.color,
          face: <MateFace mate={mate} size={20} still />,
        }))
      : [
          {
            id: "new",
            name: t("chat:sections_newThread"),
            accent: null,
            face: <NewThreadIcon className="m-0.5 size-4" />,
          },
        ];
  const asked = recipients.at(-1)!;
  const words = t("settings:quickChatFilmAnswer").split(" ");
  const recipientCount = recipients.length;
  const keyCount = keys.length;
  const wordCount = words.length;
  const film = useMemo(
    () => quickChatFilm({ recipients: recipientCount, keys: keyCount, words: wordCount }),
    [keyCount, recipientCount, wordCount],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const [player] = useState(() => new FilmPlayer());
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [choice, setChoice] = useState<boolean | null>(null);
  const plays = choice ?? !still;
  const [trying, setTrying] = useState(false);
  const inView = useInViewport(rootRef);

  // New keys or Mates are new elements, shown from the start. Without motion it rests on the answer.
  const cast = [...keys, ...recipients.map(({ id }) => id)].join();
  useEffect(() => {
    if (!rootRef.current) return;
    const unload = player.load(rootRef.current, film);
    player.seek(still ? film.poster : 0);
    return unload;
  }, [cast, film, player, still]);
  useEffect(() => {
    player.run(plays && inView && !trying);
  }, [cast, film, inView, player, plays, still, trying]);

  const showChapter = (id: FilmChapterId) => {
    const part = film.chapters.find((candidate) => candidate.id === id);
    if (part) player.seek(plays ? part.from : part.from + (part.to - part.from) * 0.7);
  };
  useEffect(() => {
    const part = film.chapters.find(({ id }) => id === chapter);
    if (!part || trying) return;
    if (!plays) {
      player.seek(part.from + (part.to - part.from) * 0.7);
      return;
    }
    let frame = 0;
    const stay = () => {
      if (player.second < part.from || player.second >= part.to - 0.02) player.seek(part.from);
      frame = requestAnimationFrame(stay);
    };
    stay();
    return () => cancelAnimationFrame(frame);
  }, [chapter, film, player, plays, trying]);

  const { fill, ink } = bubbleColors(asked.accent ?? QUICK_CHAT_NEUTRAL_ACCENT);
  const startOf = (id: FilmChapterId) => film.chapters.find((part) => part.id === id)!.from;
  return (
    <div ref={rootRef} style={{ "--film-accent": fill, "--film-ink": ink } as CSSProperties}>
      <div
        className="relative bg-[radial-gradient(color-mix(in_srgb,var(--foreground)_13%,transparent)_0.8px,transparent_1px)] bg-size-[9px_9px]"
        style={{ aspectRatio: `${STAGE.width} / ${STAGE.height}` }}
        role="img"
        aria-label={t("settings:quickChatFilmLabel")}
      >
        <FitStage width={STAGE.width} height={STAGE.height}>
          <div data-film="stage" className="absolute inset-0 select-none">
            <ChatWindow />
            <VaultWindow />
            <div
              data-film="outline"
              className={cn("absolute top-0", LIT_CLASS)}
              style={{ left: OUTLINE.x, width: OUTLINE.width, height: OUTLINE.height }}
            />
            <Pill recipients={recipients} asked={asked} words={words} />
            <div data-film="flight" className={cn("absolute top-0 left-0", LIT_CLASS)} />
            {recipients.length > 1 ? (
              <div
                data-film="tab"
                className="absolute"
                style={{ left: PILL.x, width: PILL.width, top: PILL.y + 54 }}
              >
                <div data-film="tab-press" className="flex justify-center">
                  <Keycap size="sm" label={t("settings:quickChatFilmTab")} />
                </div>
              </div>
            ) : null}
            <div
              className="absolute inset-x-0 flex justify-center gap-2.5"
              style={{ top: STAGE.height / 2 - 26 }}
            >
              {keys.map((key, index) => (
                <div key={key} data-film={`key-${index}`}>
                  <Keycap label={key} />
                </div>
              ))}
            </div>
            <div data-film="pointer" className={cn("absolute top-0 left-0", trying && "invisible")}>
              <Arrow />
              <Tag film="tag">{asked.name}</Tag>
              <Tag film="tag-private" className="bg-neutral-600 text-white">
                <CentralIcon name="lock" className="size-2.5" />
                {t("chat:pointedPrivate")}
              </Tag>
            </div>
          </div>
          <TryPointing
            name={asked.name}
            onTry={(picked) => {
              setTrying(true);
              player.seek(picked ? startOf("ask") - 0.3 : startOf("point") - 0.15);
            }}
            onLeave={() => setTrying(false)}
          />
        </FitStage>
      </div>
      <div className="flex items-center gap-1.5 border-t border-border px-3 py-2">
        {film.chapters.map(({ id }) => (
          <button
            key={id}
            type="button"
            aria-label={t("settings:quickChatFilmShow", { part: t(CHAPTER_LABELS[id]) })}
            className="min-w-0 flex-1 rounded-sm py-1.5 text-start text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => showChapter(id)}
          >
            <span className="block h-0.5 overflow-hidden rounded-full bg-foreground/12">
              <span
                data-film={`progress-${id}`}
                className="block h-full origin-left bg-foreground"
              />
            </span>
            <span data-film={`label-${id}`} className="mt-1.5 block truncate max-sm:hidden">
              {t(CHAPTER_LABELS[id])}
            </span>
          </button>
        ))}
        <IconButton
          label={plays ? t("workspace:detail_pause") : t("workspace:play")}
          onClick={() => setChoice(!plays)}
        >
          <CentralIcon name={plays ? "pause" : "play"} className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
}

function WindowBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-1.5 bg-foreground/4 px-2.5 text-ui-xs font-medium text-muted-foreground">
      {[0, 1, 2].map((dot) => (
        <span key={dot} className="size-1.75 rounded-full bg-foreground/16" />
      ))}
      <span className="ms-1.5 flex min-w-0 items-center gap-1.5 truncate">{children}</span>
    </div>
  );
}

function ChatWindow() {
  const { t } = useTranslation();
  const { x, y, width, height } = CHAT_WINDOW;
  return (
    <div data-film="chat" className={WINDOW_CLASS} style={{ left: x, top: y, width, height }}>
      <WindowBar>{SAMPLE_CHANNEL}</WindowBar>
      <div className="absolute inset-x-0" style={{ top: MESSAGE.y - y - 1 }}>
        {MESSAGES.map(({ name, color, text }) => (
          <div
            key={name}
            className="flex items-center gap-2.5 px-3.5"
            style={{ height: MESSAGE.height }}
          >
            <span
              className="grid size-6 shrink-0 place-items-center rounded-md text-ui-xs font-semibold text-white"
              style={{ backgroundColor: color }}
            >
              {name.charAt(0)}
            </span>
            <span className="min-w-0 text-ui-xs leading-snug">
              <span className="block font-semibold">{name}</span>
              <span className="block truncate text-muted-foreground">{t(text)}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function VaultWindow() {
  const { t } = useTranslation();
  const { x, y, width, height } = VAULT_WINDOW;
  return (
    <div data-film="vault" className={WINDOW_CLASS} style={{ left: x, top: y, width, height }}>
      <WindowBar>
        <CentralIcon name="lock" className="size-3" />
        {t("settings:quickChatFilmVault")}
      </WindowBar>
      {VAULT_ROWS.map((share) => (
        <div key={share} className="flex h-10.5 items-center gap-2.5 px-3.5">
          <span className="size-5.5 shrink-0 rounded-md bg-foreground/7" />
          <span className="flex-1">
            <span
              className="block h-1.5 rounded-full bg-foreground/13"
              style={{ width: `${share}%` }}
            />
          </span>
          <span className="h-1.5 w-16 rounded-full bg-foreground/13" />
        </div>
      ))}
    </div>
  );
}

function Pill({
  recipients,
  asked,
  words,
}: {
  recipients: readonly Recipient[];
  asked: Recipient;
  words: readonly string[];
}) {
  const { t } = useTranslation();
  return (
    <div
      data-film="pill"
      className="absolute overflow-hidden rounded-[19px] shadow-[0_1px_2px_rgb(0_0_0/0.06),0_18px_38px_-14px_rgb(0_0_0/0.45)]"
      style={{ left: PILL.x, top: PILL.y, width: PILL.width, height: PILL.height }}
    >
      {recipients.map(({ id, accent }, index) => (
        <span
          key={id}
          data-film={`recipient-${index}`}
          data-mini-chat-frame=""
          className="absolute inset-0 bg-(--mini-chat-surface)"
          style={accent ? ({ "--mini-chat-accent": accent } as CSSProperties) : undefined}
        />
      ))}
      <span className="absolute inset-0 rounded-[inherit] border border-foreground/12" />

      <div
        data-film="title"
        className="absolute inset-x-0 top-2 flex items-center justify-center gap-1.5 text-ui-xs font-semibold"
      >
        <span className="scale-75">{asked.face}</span>
        {asked.name}
      </div>
      <div
        data-film="question"
        className="absolute top-10 right-3 max-w-44 rounded-xl bg-(--film-accent) px-2.5 py-1.5 text-ui-xs leading-snug text-(--film-ink)"
      >
        {t("settings:quickChatFilmQuestion")}
      </div>
      <div
        data-film="answer"
        className="absolute top-22 left-3 max-w-48 rounded-xl bg-foreground/8 px-2.5 py-1.5 text-ui-xs leading-snug"
      >
        {words.map((word, index) => (
          <span key={index} data-film={`word-${index}`}>
            {`${word} `}
          </span>
        ))}
      </div>

      <span
        data-film="chip"
        className="absolute truncate rounded-full bg-foreground/11 px-2 text-center text-ui-xs leading-5"
        style={{ left: CHIP.x - PILL.x, top: CHIP.y - PILL.y, width: CHIP.width }}
      >
        {SAMPLE_CHANNEL}
      </span>
      <div className="absolute inset-x-0 bottom-0 text-ui-xs" style={{ height: PILL.height }}>
        <span data-film="line-face" className="absolute top-2.25 left-2.5">
          {recipients.map(({ id, face }, index) => (
            <span key={id} data-film={`recipient-${index}`} className="absolute">
              <span data-film={`face-${index}`} className="block">
                {face}
              </span>
            </span>
          ))}
        </span>
        <span data-film="ask" className="absolute inset-y-0 right-9 left-9.5 text-muted-foreground">
          {recipients.map(({ id, name }, index) => (
            <span
              key={id}
              data-film={`recipient-${index}`}
              className="absolute inset-0 truncate leading-[38px]"
            >
              {id === "new" ? name : t("mates:placeholder", { name })}
            </span>
          ))}
        </span>
        <span
          data-film="typed"
          className="absolute inset-y-0 left-9.5 leading-[38px] whitespace-nowrap"
        >
          {t("settings:quickChatFilmQuestion")}
        </span>
        <span className="absolute top-2 right-2 grid size-5.5 place-items-center rounded-full bg-foreground/28 text-background">
          <ArrowUpIcon className="size-3" />
        </span>
      </div>
    </div>
  );
}

function Tag({
  film,
  className,
  children,
}: {
  film?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      data-film={film}
      className={cn(
        "absolute top-4 left-3.5 flex h-5 items-center gap-1 rounded-full px-2 text-ui-xs font-semibold whitespace-nowrap",
        className ?? "bg-(--film-accent) text-(--film-ink)",
      )}
    >
      {children}
    </span>
  );
}

function Arrow() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 22 24"
      className="block h-5 w-4.5 drop-shadow-[0_1px_1.5px_rgb(0_0_0/0.45)]"
    >
      <path
        d="M2 2v17.2l4.6-4.3 3 6.9 3.3-1.4-3-6.8h6.3z"
        fill="#000"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Over the film, for the mouse only: what it points at lights up, and a click puts it in the line. */
function TryPointing({
  name,
  onTry,
  onLeave,
}: {
  name: string;
  onTry: (picked: boolean) => void;
  onLeave: () => void;
}) {
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const flightRef = useRef<HTMLDivElement>(null);
  const message =
    spot && spot.x > OUTLINE.x && spot.x < OUTLINE.x + OUTLINE.width
      ? Math.floor((spot.y - MESSAGE.y) / MESSAGE.height)
      : -1;
  const lit = message >= 0 && message < MESSAGES.length;
  const follow = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") return;
    const box = event.currentTarget.getBoundingClientRect();
    if (!spot) onTry(false);
    setSpot({
      x: ((event.clientX - box.left) / box.width) * STAGE.width,
      y: ((event.clientY - box.top) / box.height) * STAGE.height,
    });
  };
  const pick = () => {
    if (!lit) return;
    const flight = flightRef.current?.animate(
      [
        {
          opacity: 1,
          transform: `translate(${OUTLINE.x}px, ${messageTop(message)}px)`,
          width: `${OUTLINE.width}px`,
          height: `${OUTLINE.height}px`,
        },
        {
          opacity: 0.3,
          transform: `translate(${CHIP.x}px, ${CHIP.y}px)`,
          width: `${CHIP.width}px`,
          height: `${CHIP.height}px`,
        },
      ],
      { duration: prefersReducedMotion(window) ? 0 : 440, easing: EASE_SHEET },
    );
    void flight?.finished.then(
      () => onTry(true),
      () => undefined,
    );
  };
  return (
    <div
      className="absolute inset-0 cursor-none overflow-hidden"
      onPointerMove={follow}
      onPointerLeave={() => {
        if (spot) onLeave();
        setSpot(null);
      }}
      onClick={pick}
    >
      <div
        className={cn(
          "absolute top-0 transition-[translate,opacity] duration-90 ease-out motion-reduce:transition-none",
          LIT_CLASS,
          !lit && "opacity-0",
        )}
        style={{
          left: OUTLINE.x,
          width: OUTLINE.width,
          height: OUTLINE.height,
          ...(lit ? { translate: `0 ${messageTop(message)}px` } : {}),
        }}
      />
      <div ref={flightRef} className={cn("absolute top-0 left-0 opacity-0", LIT_CLASS)} />
      {spot ? (
        <div className="absolute" style={{ left: spot.x, top: spot.y }}>
          <Arrow />
          {lit ? <Tag>{name}</Tag> : null}
        </div>
      ) : null}
    </div>
  );
}
