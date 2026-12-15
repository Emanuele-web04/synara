import { describe, expect, it, vi } from "vitest";
import { createLiveDictation, joinDictationPieces } from "./liveDictation";

function fixture(showWords = true, warmup?: Promise<unknown>, canDecode = () => true) {
  const decode = vi.fn(async (_wav: { durationMs: number }, _signal: AbortSignal) => "first");
  const show = vi.fn();
  const session = createLiveDictation(24000, decode, show, { showWords, warmup, canDecode });
  const chunks: Float32Array[] = [];
  const feed = (frames: number, rms = 0.1) => {
    for (let i = 0; i < frames; i++) {
      chunks.push(Float32Array.from({ length: 2400 }, (_, n) => 0.01 + (n % 2 ? rms : -rms)));
      session.push(chunks);
    }
  };
  return { decode, show, feed, session, finish: () => session.finish(chunks) };
}

describe("live dictation", () => {
  it("reuses an exact final snapshot and never queues competing requests", async () => {
    const { decode, feed, finish } = fixture();
    feed(9);
    expect(decode).toHaveBeenCalledOnce();
    expect(await finish()).toBe("first");
    expect(decode).toHaveBeenCalledOnce();
  });
  it("skips stale previews during model startup and includes the speech captured while loading", async () => {
    const warmup = Promise.resolve();
    const { decode, feed, finish } = fixture(true, warmup);
    feed(30);
    expect(decode).not.toHaveBeenCalled();
    await warmup;
    feed(1);
    expect(decode.mock.calls[0]![0].durationMs).toBe(3100);
    expect(await finish()).toBe("first");
  });
  it.each(["empty", "rejected"])(
    "recovers from a short %s preview and reuses trailing silence",
    async (kind) => {
      const { decode, show, feed, finish } = fixture();
      if (kind === "empty") decode.mockResolvedValueOnce("");
      else decode.mockRejectedValueOnce(new Error("silent"));
      feed(9);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(show).not.toHaveBeenCalled();
      feed(9);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(show).toHaveBeenCalledWith("first");
      feed(2, 0);
      expect(await finish()).toBe("first");
      expect(decode).toHaveBeenCalledTimes(2);
    },
  );
  it("commits a preview without decoding the same phrase again when the pause settles", async () => {
    const { decode, feed, finish } = fixture();
    decode.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    feed(9);
    await new Promise((resolve) => setTimeout(resolve, 0));
    feed(6, 0);
    expect(decode).toHaveBeenCalledOnce();
    feed(2);
    expect(await finish()).toBe("first second");
    expect(decode.mock.calls[1]![0].durationMs).toBe(300);
  });
  it("keeps the full clip when speech arrives during an incomplete preview", async () => {
    const { decode, feed, finish } = fixture();
    feed(40);
    expect(decode).toHaveBeenCalledOnce();
    expect(await finish()).toBeNull();
  });
  it("decodes only the new tail after a confirmed pause, including frames during inference", async () => {
    const { decode, feed, finish } = fixture();
    decode.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    feed(4);
    feed(5, 0);
    feed(3);
    expect(await finish()).toBe("first second");
    expect(decode.mock.calls.map(([wav]) => wav.durationMs)).toEqual([900, 300]);
  });
  it("keeps waveform mode private and reuses the phrase during silence", async () => {
    const { show, feed, decode, finish } = fixture(false);
    feed(18);
    expect(decode).not.toHaveBeenCalled();
    feed(9, 0);
    expect(await finish()).toBe("first");
    expect(show).not.toHaveBeenCalled();
    expect(decode).toHaveBeenCalledOnce();
  });
  it("does not treat a long silence as part of the next 12-second speech window", async () => {
    const { decode, feed, finish } = fixture(false);
    decode.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    feed(150, 0);
    feed(5);
    feed(5, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    feed(150, 0);
    feed(5);
    feed(5, 0);
    expect(await finish()).toBe("first second");
    expect(decode).toHaveBeenCalledTimes(2);
    for (const [wav] of decode.mock.calls) expect(wav.durationMs).toBeLessThan(1500);
  });
  it("cannot lose a quiet ending or a long rolling window", async () => {
    const quiet = fixture();
    quiet.feed(4);
    quiet.feed(5, 0);
    quiet.feed(2, 0.001);
    expect(await quiet.finish()).toBeNull();
    const long = fixture(false);
    long.feed(150);
    long.feed(5, 0);
    expect(long.decode.mock.calls[0]![0].durationMs).toBeLessThanOrEqual(12000);
    expect(await long.finish()).toBeNull();
  });
  it("ignores pending and completed previews after a decoder change", async () => {
    let valid = true;
    const { feed, finish, show, decode } = fixture(true, undefined, () => valid);
    feed(9);
    await new Promise((resolve) => setTimeout(resolve, 0));
    feed(9);
    valid = false;
    expect(await finish()).toBeNull();
    expect(decode).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledOnce();
  });

  it("releases Stop when a cancelled decoder never answers", async () => {
    const { feed, finish, session, decode } = fixture();
    decode.mockReturnValueOnce(new Promise(() => {}));
    feed(9);
    const stopping = finish();
    session.cancel();
    await expect(stopping).rejects.toMatchObject({ name: "AbortError" });
  });

  it("falls back on failure and discards aborted results", async () => {
    const failed = fixture();
    failed.decode.mockRejectedValueOnce(new Error("busy"));
    failed.feed(9);
    expect(await failed.finish()).toBeNull();
    const cancelled = fixture();
    cancelled.feed(9);
    cancelled.session.cancel();
    expect(cancelled.decode.mock.calls[0]![1].aborted).toBe(true);
    await expect(cancelled.finish()).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled.show).not.toHaveBeenCalled();
  });
});

it("preserves spacing at Japanese, Chinese, Korean and mixed-language boundaries", () => {
  expect(joinDictationPieces(["今日", "は", "晴れ。", "明天", "好"])).toBe("今日は晴れ。明天好");
  expect(joinDictationPieces(["测试", "Synara", "한국어", "입력"])).toBe("测试 Synara 한국어 입력");
});
