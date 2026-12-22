// Segments arrive only with thread snapshots while deltas extend the text; stale segments would hide the tail of the reply.

import type { OrchestrationMessageTextSegment } from "./types";

export function textSegmentsCoverText(
  segments: ReadonlyArray<OrchestrationMessageTextSegment>,
  text: string,
): boolean {
  let collated = "";
  for (const segment of segments) {
    collated += segment.text;
  }
  return collated === text;
}

export function advanceMessageTextSegments(
  previous: ReadonlyArray<OrchestrationMessageTextSegment> | undefined,
  input: {
    readonly streaming: boolean;
    readonly deltaText: string;
    readonly nextText: string;
    readonly segmentStartedAt: string | undefined;
    readonly segmentSequence: number;
    readonly updatedAt: string;
  },
): OrchestrationMessageTextSegment[] | undefined {
  if (previous === undefined || previous.length === 0) {
    return undefined;
  }
  if (!input.streaming) {
    if (previous.length < 2 || !textSegmentsCoverText(previous, input.nextText)) {
      return undefined;
    }
    const tail = previous.at(-1)!;
    return [...previous.slice(0, -1), { ...tail, endedAt: input.updatedAt }];
  }
  if (input.segmentStartedAt !== undefined) {
    const opened: OrchestrationMessageTextSegment = {
      sequence: input.segmentSequence,
      startedAt: input.segmentStartedAt,
      endedAt: input.updatedAt,
      text: input.deltaText,
    };
    const restartedIndex = previous.findIndex(
      (segment) => segment.sequence === input.segmentSequence,
    );
    return restartedIndex >= 0 ? previous.with(restartedIndex, opened) : [...previous, opened];
  }
  const tail = previous.at(-1)!;
  return [
    ...previous.slice(0, -1),
    { ...tail, text: `${tail.text}${input.deltaText}`, endedAt: input.updatedAt },
  ];
}
