// VENDORED from @kitlangton/hex 0.3.1 (anomalyco/hex sdk/typescript, MIT).
// Local changes: relative imports drop the `.js` extension, and host.ts
// spawns through @synara/shared/processRuntime. See ../../../ATTRIBUTION.md.
import { HexError } from "./errors";
import { boolean, invalid, isModelId, number, record, string } from "./protocol";
import { consumeSse } from "./sse";
import type {
  ModelId,
  RequestOptions,
  StreamCreateOptions,
  StreamEvent,
  StreamFinishOptions,
  StreamHandle,
  StreamResult,
  StreamSampleFormat,
  StreamSamples,
  StreamSegment,
} from "./types";

/** The local API's per-request audio limit; a multiple of every sample size. */
const MAX_AUDIO_BYTES = 256 * 1024;
const SAMPLE_RATE = 16_000;

const sampleFormat = (value: unknown): StreamSampleFormat | undefined =>
  value === "f32le" || value === "s16le" ? value : undefined;

const count = (value: unknown): number | undefined => {
  const decoded = number(value);
  return decoded !== undefined && Number.isInteger(decoded) && decoded >= 0 ? decoded : undefined;
};

const modelId = (value: unknown): ModelId | undefined => {
  const decoded = string(value);
  return decoded !== undefined && isModelId(decoded) ? decoded : undefined;
};

export const decodeStreamCreate = (
  value: unknown,
): Omit<StreamHandle, "events" | "pushSamples" | "heartbeat" | "finish" | "cancel"> => {
  const input = record(value);
  const id = input && count(input.id);
  const ownerToken = input && string(input.ownerToken);
  const model = input && modelId(input.model);
  const language = input && string(input.language);
  const format = input && sampleFormat(input.sampleFormat);
  const partials = input && boolean(input.partials);
  const leaseMs = input && count(input.leaseMs);
  if (
    id === undefined ||
    id <= 0 ||
    ownerToken === undefined ||
    ownerToken.length < 32 ||
    model === undefined ||
    language === undefined ||
    input?.sampleRate !== SAMPLE_RATE ||
    format === undefined ||
    partials === undefined ||
    leaseMs === undefined
  )
    return invalid("stream create response");
  return {
    id,
    ownerToken,
    model,
    language,
    sampleRate: SAMPLE_RATE,
    sampleFormat: format,
    partials,
    leaseMs,
  };
};

const decodeSegment = (value: unknown): StreamSegment | undefined => {
  const input = record(value);
  const segment = input && count(input.segment);
  const startMs = input && count(input.startMs);
  const endMs = input && count(input.endMs);
  const text = input && string(input.text);
  if (
    segment === undefined ||
    startMs === undefined ||
    endMs === undefined ||
    endMs < startMs ||
    text === undefined
  )
    return undefined;
  return { segment, startMs, endMs, text };
};

const decodeSegments = (value: unknown): readonly StreamSegment[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const segments: StreamSegment[] = [];
  for (const item of value) {
    const segment = decodeSegment(item);
    if (segment === undefined) return undefined;
    segments.push(segment);
  }
  return segments;
};

export const decodeStreamResult = (value: unknown): StreamResult => {
  const input = record(value);
  const text = input && string(input.text);
  const segments = input && decodeSegments(input.segments);
  const durationMs = input && count(input.durationMs);
  const processed = input && (input.processed === undefined ? undefined : string(input.processed));
  if (
    text === undefined ||
    segments === undefined ||
    durationMs === undefined ||
    (input?.processed !== undefined && processed === undefined)
  )
    return invalid("stream result");
  return { text, segments, durationMs, ...(processed === undefined ? {} : { processed }) };
};

export const decodeStreamEvent = (value: unknown): StreamEvent => {
  const input = record(value);
  switch (input?.type) {
    case "ready": {
      const id = count(input.id);
      const model = modelId(input.model);
      const language = string(input.language);
      const format = sampleFormat(input.sampleFormat);
      const partials = boolean(input.partials);
      if (
        id === undefined ||
        model === undefined ||
        language === undefined ||
        format === undefined ||
        partials === undefined
      )
        break;
      return { type: "ready", id, model, language, sampleFormat: format, partials };
    }
    case "partial": {
      const segment = count(input.segment);
      const stable = string(input.stable);
      const tentative = string(input.tentative);
      if (segment === undefined || stable === undefined || tentative === undefined) break;
      return { type: "partial", segment, stable, tentative };
    }
    case "segment": {
      const segment = decodeSegment(input);
      if (segment === undefined) break;
      return { type: "segment", ...segment };
    }
    case "final": {
      const { text, segments, durationMs } = decodeStreamResult({ ...input, processed: undefined });
      return { type: "final", text, segments, durationMs };
    }
    case "error": {
      const code = string(input.code);
      const message = string(input.message);
      if (code === undefined || message === undefined) break;
      return { type: "error", code, message };
    }
    case "cancelled":
      return { type: "cancelled" };
  }
  return invalid("stream event");
};

const sampleBytes = (format: StreamSampleFormat): number => (format === "f32le" ? 4 : 2);

/** Little-endian bytes of `samples`, whatever this platform's byte order. */
export const encodeSamples = (samples: StreamSamples, format: StreamSampleFormat): Uint8Array => {
  if (samples instanceof Float32Array || samples instanceof Int16Array) {
    const expected = samples instanceof Float32Array ? "f32le" : "s16le";
    if (expected !== format) {
      throw new HexError("request-failed", `HEX stream expects ${format} samples, not ${expected}`);
    }
    const bytes = new Uint8Array(samples.length * sampleBytes(format));
    const view = new DataView(bytes.buffer);
    for (let index = 0; index < samples.length; index++) {
      if (samples instanceof Float32Array) view.setFloat32(index * 4, samples[index] ?? 0, true);
      else view.setInt16(index * 2, samples[index] ?? 0, true);
    }
    return bytes;
  }
  const bytes = samples instanceof ArrayBuffer ? new Uint8Array(samples) : samples;
  if (bytes.byteLength % sampleBytes(format) !== 0) {
    throw new HexError("request-failed", `HEX stream audio must hold whole ${format} samples`);
  }
  return bytes;
};

const isTerminal = (event: StreamEvent): boolean =>
  event.type === "final" || event.type === "error" || event.type === "cancelled";

export interface StreamDependencies {
  readonly request: (
    path: string,
    init?: RequestInit,
    signal?: AbortSignal,
  ) => Promise<{ readonly response: Response; readonly signal: AbortSignal }>;
  readonly json: (context: {
    readonly response: Response;
    readonly signal: AbortSignal;
  }) => Promise<unknown>;
  readonly boundedStream: <A>(
    bufferSize: number,
    failureMessage: string,
    consume: (push: (value: A) => void, signal: AbortSignal) => Promise<void>,
    droppable?: (value: A) => boolean,
  ) => AsyncIterable<A>;
}

export const makeStreams = ({ request, json, boundedStream }: StreamDependencies) => {
  const create = async (options: StreamCreateOptions): Promise<StreamHandle> => {
    const created = decodeStreamCreate(
      await json(
        await request(
          "/streams",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              sampleFormat: options.sampleFormat,
              sampleRate: SAMPLE_RATE,
              ...(options.model === undefined ? {} : { model: options.model }),
              ...(options.language === undefined ? {} : { language: options.language }),
            }),
          },
          options.signal,
        ),
      ),
    );
    const path = `/streams/${created.id}`;
    const headers = { "x-hex-stream-token": created.ownerToken };
    const post = (action: string, options?: RequestOptions, init: RequestInit = {}) =>
      request(
        `${path}/${action}`,
        {
          ...init,
          method: "POST",
          headers: { ...headers, ...init.headers },
        },
        options?.signal,
      );

    return {
      ...created,
      // Partials are superseded by the next one; segments and the end are never dropped.
      events: () =>
        boundedStream<StreamEvent>(
          64,
          "HEX stream event stream failed",
          async (push, streamSignal) => {
            const { response, signal } = await request(`${path}/events`, { headers }, streamSignal);
            await consumeSse(response, signal, "stream event", (data) => {
              if (data === "") return false;
              let value: unknown;
              try {
                value = JSON.parse(data);
              } catch (cause) {
                throw new HexError("invalid-response", "HEX returned a malformed stream event", {
                  cause,
                });
              }
              const event = decodeStreamEvent(value);
              push(event);
              return isTerminal(event);
            });
          },
          (event) => event.type === "partial",
        ),
      pushSamples: async (samples, options) => {
        const bytes = encodeSamples(samples, created.sampleFormat);
        for (let start = 0; start < bytes.byteLength; start += MAX_AUDIO_BYTES) {
          const body = bytes.slice(
            start,
            Math.min(start + MAX_AUDIO_BYTES, bytes.byteLength),
          ).buffer;
          await post("audio", options, {
            headers: { "content-type": "application/octet-stream" },
            body,
          });
        }
      },
      heartbeat: async (options) => {
        await post("heartbeat", options);
      },
      finish: async (options) => {
        const query =
          options?.process === undefined
            ? ""
            : `?${new URLSearchParams({ process: options.process })}`;
        return decodeStreamResult(await json(await post(`finish${query}`, options)));
      },
      cancel: async (options) => {
        await post("cancel", options);
      },
    };
  };
  return { create };
};
