import type { DesktopPointedThing, ThreadId } from "@synara/contracts";

import { attachedParts, attachPointedThing, detachPointedThing } from "./pointedThing";

/** What one chat's unsent message points at. */
export class QuickChatPicks {
  readonly #threadId: ThreadId;
  #things: readonly DesktopPointedThing[] = [];
  // One change at a time: a pick replaces the ones before it, which must be in the draft by then.
  #queue: Promise<void> = Promise.resolve();
  #changing = 0;

  constructor(threadId: ThreadId) {
    this.#threadId = threadId;
  }

  get empty(): boolean {
    if (this.#changing > 0) return false;
    return !this.#things.some((thing) => attachedParts(this.#threadId, thing) !== null);
  }

  add(thing: DesktopPointedThing): Promise<void> {
    const replaced = thing.adds ? [] : this.#things;
    this.#things = thing.adds ? [...this.#things, thing] : [thing];
    return this.#enqueue(async () => {
      for (const old of replaced) detachPointedThing(this.#threadId, old);
      await attachPointedThing(this.#threadId, thing);
    });
  }

  /** The user asks another chat instead: whatever is still in the draft goes along. */
  moveTo(other: QuickChatPicks): Promise<void> {
    const things = this.#things;
    const attached = this.#queue;
    this.#things = [];
    other.#things = [...other.#things, ...things];
    return other.#enqueue(async () => {
      await attached;
      for (const thing of things) {
        const kept = detachPointedThing(this.#threadId, thing);
        if (kept) await attachPointedThing(other.#threadId, kept);
      }
    });
  }

  sent(): void {
    this.#things = [];
  }

  #enqueue(change: () => Promise<void>): Promise<void> {
    this.#changing += 1;
    this.#queue = this.#queue
      .then(change)
      .catch((error: unknown) =>
        console.warn("[quick chat] Could not attach what you pointed at", error),
      )
      .finally(() => {
        this.#changing -= 1;
      });
    return this.#queue;
  }
}
