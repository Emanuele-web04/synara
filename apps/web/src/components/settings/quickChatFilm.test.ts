import { describe, expect, it } from "vitest";

import { FILM_RECIPIENTS, quickChatFilm } from "./quickChatFilm";

describe("quickChatFilm", () => {
  it.each([1, FILM_RECIPIENTS])("only ever runs forward with %i to ask", (recipients) => {
    const film = quickChatFilm({ recipients, keys: 3, words: 13 });
    for (const [part, frames] of Object.entries(film.tracks)) {
      const offsets = frames.map(({ offset }) => Number(offset));
      expect(offsets.at(0), part).toBe(0);
      expect(offsets.at(-1), part).toBe(1);
      expect(offsets, part).toEqual(offsets.toSorted((a, b) => a - b));
    }
  });

  it("leaves out switching when there is nobody to switch to", () => {
    const alone = quickChatFilm({ recipients: 1, keys: 3, words: 13 });

    expect(alone.chapters.map(({ id }) => id)).toEqual(["open", "point", "ask", "private"]);
    expect(alone.chapters.at(-1)?.to).toBeCloseTo(alone.seconds);
    expect(alone.poster).toBeLessThan(alone.seconds);
  });
});
