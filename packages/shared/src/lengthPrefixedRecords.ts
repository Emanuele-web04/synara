/** Payload passed through untouched: it is already a frame envelope, and decoding here would duplicate the codec. */

import { ByteAccumulator } from "./byteAccumulator";

export const LENGTH_PREFIX_BYTES = 4;
export const DEFAULT_MAX_RECORD_BYTES = 8 * 1024 * 1024;

export class LengthPrefixedRecordError extends Error {
  readonly declaredBytes: number;
  readonly maxBytes: number;

  constructor(declaredBytes: number, maxBytes: number) {
    super(`Length-prefixed record claims ${declaredBytes} bytes, past the ${maxBytes} byte limit`);
    this.name = "LengthPrefixedRecordError";
    this.declaredBytes = declaredBytes;
    this.maxBytes = maxBytes;
  }
}

/** Oversize throws rather than skips: the length comes from the same bytes needed to find the next record, so framing is lost. */
export class LengthPrefixedRecordParser {
  private readonly pending = new ByteAccumulator();

  constructor(private readonly maxRecordBytes: number = DEFAULT_MAX_RECORD_BYTES) {}

  push(chunk: Uint8Array): readonly Uint8Array[] {
    this.pending.append(chunk);

    const payloads: Uint8Array[] = [];
    while (this.pending.byteLength >= LENGTH_PREFIX_BYTES) {
      const length = this.pending.readUInt32LE(0);
      if (length > this.maxRecordBytes) {
        throw new LengthPrefixedRecordError(length, this.maxRecordBytes);
      }
      if (this.pending.byteLength < LENGTH_PREFIX_BYTES + length) break;
      this.pending.skip(LENGTH_PREFIX_BYTES);
      payloads.push(this.pending.take(length));
    }
    return payloads;
  }
}

export function encodeLengthPrefixedRecord(payload: Uint8Array): Buffer {
  const record = Buffer.alloc(LENGTH_PREFIX_BYTES + payload.byteLength);
  record.writeUInt32LE(payload.byteLength, 0);
  record.set(payload, LENGTH_PREFIX_BYTES);
  return record;
}
