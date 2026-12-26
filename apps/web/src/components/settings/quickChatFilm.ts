import { EASE_ARRIVE, EASE_SHEET } from "~/miniChat/miniChatMotion";

export type FilmChapterId = "open" | "switch" | "point" | "ask" | "private";

export interface FilmChapter {
  readonly id: FilmChapterId;
  readonly from: number;
  readonly to: number;
}

export interface QuickChatFilm {
  readonly seconds: number;
  readonly chapters: readonly FilmChapter[];
  /** By the selector of what they move. */
  readonly tracks: Readonly<Record<string, Keyframe[]>>;
  /** What a still shows: the answer. */
  readonly poster: number;
}

export const STAGE = { width: 624, height: 300 } as const;
export const CHAT_WINDOW = { x: 30, y: 38, width: 312, height: 224 } as const;
export const VAULT_WINDOW = { x: 40, y: 52, width: 300, height: 208 } as const;
export const PILL = { x: 362, y: 38, width: 246, height: 38, chipHeight: 62, openHeight: 224 };
export const CHIP = { x: PILL.x + 38, y: PILL.y + 8, width: 72, height: 20 } as const;
/** The messages, from the top of the stage. */
export const MESSAGE = { y: 70, height: 58 } as const;
export const OUTLINE = { x: 36, width: 300, height: 54 } as const;
export const messageTop = (index: number) => MESSAGE.y + index * MESSAGE.height + 2;
/** The message the film asks about. */
export const ASKED_MESSAGE = 1;

const GLIDE = "cubic-bezier(0.45, 0, 0.2, 1)";
const SECONDS = 16.6;
const CHAPTERS: readonly FilmChapter[] = [
  { id: "open", from: 0, to: 2.5 },
  { id: "switch", from: 2.5, to: 4.9 },
  { id: "point", from: 4.9, to: 8.2 },
  { id: "ask", from: 8.2, to: 13 },
  { id: "private", from: 13, to: SECONDS },
];
const SWITCH_AT = [2.98, 3.56, 4.14] as const;
/** As many as the film has time to go through. */
export const FILM_RECIPIENTS = SWITCH_AT.length + 1;

/** At this second it looks like this; the easing is the one that leads there. */
type Stop = readonly [at: number, look: Keyframe, easing?: string];

const at = (x: number, y: number, scale = 1): Keyframe => ({
  transform: `translate(${x}px, ${y}px) scale(${scale})`,
});
const opacity = (value: number): Keyframe => ({ opacity: value });
/** Seen from the first pair of seconds to the second. */
const seen = (from: number, until: number, fade = 0.25): Stop[] => [
  [from, opacity(0)],
  [from + fade, opacity(1), "linear"],
  [until, opacity(1)],
  [until + fade, opacity(0), "linear"],
];

export function quickChatFilm({
  recipients,
  keys,
  words,
}: {
  recipients: number;
  keys: number;
  words: number;
}): QuickChatFilm {
  // With nobody to switch to, that part is not in it.
  const cut = recipients > 1 ? null : CHAPTERS[1]!;
  const cutLength = cut ? cut.to - cut.from : 0;
  const seconds = SECONDS - cutLength;
  const time = (second: number) => (cut && second >= cut.to ? second - cutLength : second);
  const track = (...stops: readonly Stop[]): Keyframe[] => {
    const kept = stops.filter(([second]) => !cut || second <= cut.from || second >= cut.to);
    const all: readonly Stop[] = [[0, kept[0]![1]], ...kept, [SECONDS, kept.at(-1)![1]]];
    return all.map(([second, look], index) => ({
      ...look,
      offset: Math.min(1, time(second) / seconds),
      easing: all[index + 1]?.[2] ?? EASE_ARRIVE,
    }));
  };

  const message = messageTop(ASKED_MESSAGE);
  const tracks: Record<string, Keyframe[]> = {
    stage: track(
      [0, opacity(0)],
      [0.25, opacity(1), "linear"],
      [16.15, opacity(1)],
      [16.6, opacity(0), "linear"],
    ),
    chat: track(
      [1.45, { ...opacity(0.42), ...at(0, 0) }],
      [2.1, { ...opacity(1), ...at(0, 0) }],
      [13.25, { ...opacity(1), ...at(0, 0) }],
      [13.95, { ...opacity(0.2), ...at(-22, 4, 0.97) }, EASE_SHEET],
    ),
    vault: track(
      [13.25, { ...opacity(0), ...at(40, 0) }],
      [13.95, { ...opacity(1), ...at(0, 0) }, EASE_SHEET],
    ),
    pill: track(
      [1.12, { ...opacity(0), ...at(0, -9, 0.955), height: `${PILL.height}px` }],
      [1.52, { ...opacity(1), ...at(0, 0), height: `${PILL.height}px` }],
      [7.1, { ...opacity(1), ...at(0, 0), height: `${PILL.height}px` }],
      [7.42, { ...opacity(1), ...at(0, 0), height: `${PILL.chipHeight}px` }],
      [9.5, { ...opacity(1), ...at(0, 0), height: `${PILL.chipHeight}px` }],
      [10.1, { ...opacity(1), ...at(0, 0), height: `${PILL.openHeight}px` }, EASE_SHEET],
      [13, { ...opacity(1), ...at(0, 0), height: `${PILL.openHeight}px` }],
      [13.4, { ...opacity(1), ...at(0, 0), height: `${PILL.height}px` }, EASE_SHEET],
    ),
    tab: track(
      [2.5, { ...opacity(0), ...at(0, 8) }],
      [2.8, { ...opacity(1), ...at(0, 0) }],
      [4.5, { ...opacity(1), ...at(0, 0) }],
      [4.75, { ...opacity(0), ...at(0, 0) }, "linear"],
    ),
    "tab-press": track(
      ...SWITCH_AT.slice(0, recipients - 1).flatMap((press): Stop[] => [
        [press - 0.08, at(0, 0)],
        [press - 0.02, at(0, 3)],
        [press + 0.06, at(0, 3)],
        [press + 0.2, at(0, 0)],
      ]),
      [4.9, at(0, 0)],
    ),
    pointer: track(
      [4.75, { ...opacity(0), ...at(350, 290) }],
      [4.95, { ...opacity(1), ...at(300, 210) }, "linear"],
      [5.45, { ...opacity(1), ...at(196, 100) }, GLIDE],
      [5.75, { ...opacity(1), ...at(196, 100) }],
      [6.25, { ...opacity(1), ...at(214, 220) }, GLIDE],
      [6.5, { ...opacity(1), ...at(214, 220) }],
      [6.85, { ...opacity(1), ...at(206, 160) }, GLIDE],
      [6.98, { ...opacity(1), ...at(206, 160) }],
      [7.05, { ...opacity(1), ...at(206, 160, 0.87) }],
      [7.25, { ...opacity(1), ...at(206, 160) }],
      [7.6, { ...opacity(1), ...at(206, 160) }],
      [7.8, { ...opacity(0), ...at(206, 160) }, "linear"],
      [13.6, { ...opacity(0), ...at(330, 288) }],
      [13.8, { ...opacity(1), ...at(300, 250) }, "linear"],
      [14.45, { ...opacity(1), ...at(190, 146) }, GLIDE],
      [15, { ...opacity(1), ...at(190, 146) }],
      [15.7, { ...opacity(1), ...at(236, 200) }, GLIDE],
    ),
    outline: track(
      [5.2, { ...opacity(0), ...at(0, messageTop(0)) }],
      [5.28, { ...opacity(1), ...at(0, messageTop(0)) }],
      [5.9, { ...opacity(1), ...at(0, messageTop(0)) }],
      [6, { ...opacity(1), ...at(0, message) }],
      [6.1, { ...opacity(1), ...at(0, message) }],
      [6.2, { ...opacity(1), ...at(0, messageTop(2)) }],
      [6.58, { ...opacity(1), ...at(0, messageTop(2)) }],
      [6.68, { ...opacity(1), ...at(0, message) }],
      [7.12, { ...opacity(1), ...at(0, message) }],
      [7.2, { ...opacity(0), ...at(0, message) }, "linear"],
    ),
    tag: track(...seen(5.2, 7.05, 0.1)),
    "tag-private": track(...seen(14, 16.2, 0.15)),
    // What was clicked, on its way into the line.
    flight: track(
      [
        7.1,
        {
          ...opacity(0),
          ...at(OUTLINE.x, message),
          width: `${OUTLINE.width}px`,
          height: `${OUTLINE.height}px`,
        },
      ],
      [
        7.12,
        {
          ...opacity(1),
          ...at(OUTLINE.x, message),
          width: `${OUTLINE.width}px`,
          height: `${OUTLINE.height}px`,
        },
      ],
      [
        7.56,
        {
          ...opacity(1),
          ...at(CHIP.x, CHIP.y),
          width: `${CHIP.width}px`,
          height: `${CHIP.height}px`,
        },
        EASE_SHEET,
      ],
      [
        7.66,
        {
          ...opacity(0),
          ...at(CHIP.x, CHIP.y),
          width: `${CHIP.width}px`,
          height: `${CHIP.height}px`,
        },
        "linear",
      ],
    ),
    chip: track(
      [7.5, opacity(0)],
      [7.6, opacity(1), "linear"],
      [9.5, opacity(1)],
      [9.62, opacity(0), "linear"],
    ),
    // An open chat has no face in its line, so the words move over.
    ask: track(
      [8.3, { ...opacity(1), ...at(0, 0) }],
      [8.36, { ...opacity(0), ...at(0, 0) }, "linear"],
      [9.6, { ...opacity(0), ...at(-26, 0) }],
      [9.8, { ...opacity(1), ...at(-26, 0) }, "linear"],
      [13, { ...opacity(1), ...at(-26, 0) }],
      [13.3, { ...opacity(1), ...at(0, 0) }],
    ),
    typed: track(
      [8.35, { ...opacity(1), clipPath: "inset(0 100% 0 0)" }],
      [9.3, { ...opacity(1), clipPath: "inset(0 0% 0 0)" }, "steps(18)"],
      [9.55, { ...opacity(1), clipPath: "inset(0 0% 0 0)" }],
      [9.6, { ...opacity(0), clipPath: "inset(0 0% 0 0)" }, "linear"],
    ),
    "line-face": track(
      [9.6, opacity(1)],
      [9.8, opacity(0), "linear"],
      [13, opacity(0)],
      [13.2, opacity(1), "linear"],
    ),
    title: track(...seen(9.85, 12.95, 0.15)),
    question: track(
      [9.75, { ...opacity(0), ...at(0, 10) }],
      [10.05, { ...opacity(1), ...at(0, 0) }],
      [12.95, { ...opacity(1), ...at(0, 0) }],
      [13.1, { ...opacity(0), ...at(0, 0) }, "linear"],
    ),
    answer: track(...seen(10.5, 12.95, 0.15)),
  };
  for (let index = 0; index < words; index += 1) {
    const start = 10.6 + (index * 0.9) / words;
    tracks[`word-${index}`] = track([start, opacity(0)], [start + 0.25, opacity(1), "linear"]);
  }
  for (let index = 0; index < keys; index += 1) {
    const rise = 0.12 + index * 0.07;
    const leave = 1.5 + index * 0.03;
    tracks[`key-${index}`] = track(
      [rise, { ...opacity(0), ...at(0, 20) }],
      [rise + 0.42, { ...opacity(1), ...at(0, 0) }],
      [leave, { ...opacity(1), ...at(0, 0) }],
      [leave + 0.42, { ...opacity(0), ...at(0, 26, 0.94) }, GLIDE],
    );
    const press = 0.92 + index * 0.05;
    tracks[`key-press-${index}`] = track(
      [press, at(0, 0)],
      [press + 0.08, at(0, 3)],
      [1.2, at(0, 3)],
      [1.36, at(0, 0)],
    );
  }
  for (let index = 0; index < recipients; index += 1) {
    const from = index === 0 ? null : SWITCH_AT[index - 1]!;
    const until = index === recipients - 1 ? null : SWITCH_AT[index]!;
    const stops: Stop[] = [
      ...(from === null
        ? []
        : ([
            [from, opacity(0)],
            [from + 0.14, opacity(1), "linear"],
          ] as const)),
      ...(until === null
        ? []
        : ([
            [until, opacity(1)],
            [until + 0.14, opacity(0), "linear"],
          ] as const)),
    ];
    tracks[`recipient-${index}`] = track(
      ...(stops.length > 0 ? stops : [[0, opacity(1)] as const]),
    );
    tracks[`face-${index}`] =
      from === null ? track([0, at(0, 0)]) : track([from, at(0, 0, 0.7)], [from + 0.3, at(0, 0)]);
  }

  const chapters = CHAPTERS.filter((chapter) => chapter !== cut).map(({ id, from, to }) => ({
    id,
    from: time(from),
    to: time(to),
  }));
  for (const { id, from, to } of chapters) {
    tracks[`progress-${id}`] = [
      { transform: "scaleX(0)", offset: 0 },
      { transform: "scaleX(0)", offset: from / seconds },
      { transform: "scaleX(1)", offset: to / seconds },
      { transform: "scaleX(1)", offset: 1 },
    ];
    const now = { color: "var(--foreground)" };
    const other = { color: "var(--muted-foreground)" };
    tracks[`label-${id}`] = [
      { ...other, offset: 0, easing: "step-end" },
      { ...now, offset: from / seconds, easing: "step-end" },
      { ...other, offset: Math.min(1, to / seconds), easing: "step-end" },
      { ...other, offset: 1 },
    ];
  }
  return {
    seconds,
    chapters,
    tracks: Object.fromEntries(
      Object.entries(tracks).map(([name, frames]) => [
        // A key is pressed into its base, which stays.
        name.startsWith("key-press-")
          ? `[data-film="${name.replace("press-", "")}"] [data-slot="keycap"] > :last-child`
          : `[data-film="${name}"]`,
        frames,
      ]),
    ),
    poster: time(12.4),
  };
}
