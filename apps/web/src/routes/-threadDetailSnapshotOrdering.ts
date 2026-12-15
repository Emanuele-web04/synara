/** An older snapshot is legitimate only as a server reset, observable while the cursor is still the cached resume seed. */
export function shouldApplyThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly appliedSequence: number | undefined;
  readonly resumeSeedSequence: number | undefined;
}): boolean {
  if (input.appliedSequence === undefined || input.snapshotSequence >= input.appliedSequence) {
    return true;
  }
  return (
    input.resumeSeedSequence !== undefined && input.appliedSequence === input.resumeSeedSequence
  );
}

interface SequencedEvent {
  readonly sequence: number;
}

export interface PreSnapshotThreadEventBuffer<TEvent extends SequencedEvent> {
  readonly events: TEvent[];
  droppedThroughSequence: number;
}

export function createPreSnapshotThreadEventBuffer<
  TEvent extends SequencedEvent,
>(): PreSnapshotThreadEventBuffer<TEvent> {
  return { events: [], droppedThroughSequence: -1 };
}

export function bufferPreSnapshotThreadEvent<TEvent extends SequencedEvent>(
  buffer: PreSnapshotThreadEventBuffer<TEvent>,
  event: TEvent,
  limit: number,
): void {
  const normalizedLimit = Math.max(1, Math.floor(limit));
  if (buffer.events.length >= normalizedLimit) {
    const dropped = buffer.events.splice(0, buffer.events.length - normalizedLimit + 1);
    for (const droppedEvent of dropped) {
      buffer.droppedThroughSequence = Math.max(
        buffer.droppedThroughSequence,
        droppedEvent.sequence,
      );
    }
  }
  buffer.events.push(event);
}

export function drainPreSnapshotThreadEvents<TEvent extends SequencedEvent>(
  buffer: PreSnapshotThreadEventBuffer<TEvent> | undefined,
  appliedSequence: number,
): { readonly events: TEvent[]; readonly lostEvents: boolean } {
  if (buffer === undefined) {
    return { events: [], lostEvents: false };
  }
  if (buffer.droppedThroughSequence > appliedSequence) {
    return { events: [], lostEvents: true };
  }
  const events: TEvent[] = [];
  let latestSequence = appliedSequence;
  for (const event of buffer.events.toSorted((left, right) => left.sequence - right.sequence)) {
    if (event.sequence > latestSequence) {
      latestSequence = event.sequence;
      events.push(event);
    }
  }
  return { events, lostEvents: false };
}
