import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  parseCuaActionDiagnostics,
  type CuaActionDiagnostics,
} from "@synara/shared/cuaActionDiagnostics";
import type {
  ComputerAuditEffect,
  ComputerGetAuditHistoryInput,
  ComputerGetAuditHistoryResult,
} from "@synara/contracts";
import { readComputerAuditHistory } from "./computerAuditHistory.ts";
import { computerAuditTailLines, readComputerAuditFileTail } from "./computerAuditFile.ts";

export const COMPUTER_AUDIT_MAX_ENTRIES = 10_000;
export const COMPUTER_AUDIT_MAX_BYTES = 2 * 1024 * 1024;
const COMPUTER_AUDIT_COMPACT_TO = Math.floor(COMPUTER_AUDIT_MAX_ENTRIES / 2);
const COMPUTER_AUDIT_COMPACT_BYTES = Math.floor(COMPUTER_AUDIT_MAX_BYTES / 2);

export type { ComputerAuditEffect } from "@synara/contracts";

export interface ComputerAuditEntry {
  readonly ts: string;
  readonly tool: string;
  readonly threadId?: string;
  readonly turnId?: string;
  readonly gatewayRequestId?: string;
  readonly target?: {
    readonly windowId?: string;
    readonly pid?: number;
    readonly app?: string;
    readonly bundleId?: string;
  };
  readonly args?: Record<string, unknown>;
  readonly effect: ComputerAuditEffect;
  readonly code?: string;
  readonly diagnostics?: CuaActionDiagnostics;
  readonly layer?: "driver-host" | "native-driver" | "server-manager";
}

/** These keys carry user payloads that could hold secrets (text, values, clipboard, arguments, file paths), so only sizes are recorded. */
const COMPUTER_AUDIT_SENSITIVE_ARGS: ReadonlySet<string> = new Set([
  "text",
  "value",
  "arguments",
  "files",
  "image_path",
  "file_path",
  "clipboard",
  "contents",
  "data",
  "payload",
]);

const COMPUTER_AUDIT_MAX_STRING = 256;

export function computerAuditGatewayRequestId(value: unknown): { gatewayRequestId?: string } {
  const id =
    typeof value === "string"
      ? value
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : undefined;
  return id !== undefined && /^[A-Za-z0-9_.:-]{1,128}$/.test(id) ? { gatewayRequestId: id } : {};
}

export function summarizeComputerAuditArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = summarizeComputerAuditValue(key, value);
  }
  return out;
}

function summarizeComputerAuditValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (COMPUTER_AUDIT_SENSITIVE_ARGS.has(key)) return { chars: value.length };
    return value.length > COMPUTER_AUDIT_MAX_STRING
      ? `${value.slice(0, COMPUTER_AUDIT_MAX_STRING)}…`
      : value;
  }
  if (Array.isArray(value)) {
    if (key === "steps") {
      return {
        count: value.length,
        types: value
          .map((step) =>
            step !== null && typeof step === "object" && !Array.isArray(step)
              ? String(Reflect.get(step, "type") ?? "unknown")
              : "unknown",
          )
          .slice(0, 64),
      };
    }
    if (COMPUTER_AUDIT_SENSITIVE_ARGS.has(key)) return { items: value.length };
    return value
      .slice(0, 64)
      .map((item) =>
        typeof item === "number" || typeof item === "boolean"
          ? item
          : typeof item === "string"
            ? item.slice(0, COMPUTER_AUDIT_MAX_STRING)
            : "[object]",
      );
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [innerKey, innerValue] of Object.entries(value as Record<string, unknown>)) {
      out[innerKey] =
        typeof innerValue === "number" || typeof innerValue === "boolean"
          ? innerValue
          : typeof innerValue === "string"
            ? COMPUTER_AUDIT_SENSITIVE_ARGS.has(innerKey)
              ? { chars: innerValue.length }
              : innerValue.slice(0, COMPUTER_AUDIT_MAX_STRING)
            : innerValue === null
              ? null
              : "[object]";
    }
    return out;
  }
  return `[${typeof value}]`;
}

export class ComputerAuditLog {
  /** Loaded on the first append so a pre-existing log counts toward the caps, not only this boot's writes. */
  private entries = 0;
  private bytes = 0;
  private loaded = false;
  private needsSeparator = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  record(entry: Omit<ComputerAuditEntry, "ts">): void {
    if (this.filePath === undefined) return;
    try {
      // Re-project at the persistence boundary in case a caller supplied extra native fields despite its static type.
      const { diagnostics: suppliedDiagnostics, ...metadata } = entry;
      const diagnostics = parseCuaActionDiagnostics({ diagnostics: suppliedDiagnostics });
      const line = `${JSON.stringify({
        ts: this.now().toISOString(),
        ...metadata,
        ...(diagnostics ? { diagnostics } : {}),
      })}\n`;
      if (Buffer.byteLength(line, "utf8") > COMPUTER_AUDIT_MAX_BYTES) return;
      this.chain = this.chain.then(() => this.append(line));
    } catch {}
  }

  async flush(): Promise<void> {
    await this.chain;
  }

  async readHistory(input: ComputerGetAuditHistoryInput): Promise<ComputerGetAuditHistoryResult> {
    await this.flush();
    return readComputerAuditHistory(this.filePath, input);
  }

  private async append(line: string): Promise<void> {
    const filePath = this.filePath;
    if (filePath === undefined) return;
    try {
      if (!this.loaded) {
        const existing = await readComputerAuditFileTail(filePath, COMPUTER_AUDIT_MAX_BYTES);
        if (existing !== null) {
          this.bytes = existing.totalBytes;
          this.needsSeparator = existing.contents.length > 0 && existing.contents.at(-1) !== 10;
          this.entries = this.needsSeparator ? 1 : 0;
          const lines = computerAuditTailLines(existing);
          while (this.entries <= COMPUTER_AUDIT_MAX_ENTRIES && !lines.next().done) {
            this.entries += 1;
          }
        }
        this.loaded = true;
      }
      await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
      const content = this.needsSeparator ? `\n${line}` : line;
      await appendFile(filePath, content, { mode: 0o600 });
      this.needsSeparator = false;
      this.entries += 1;
      this.bytes += Buffer.byteLength(content, "utf8");
      if (this.entries > COMPUTER_AUDIT_MAX_ENTRIES || this.bytes > COMPUTER_AUDIT_MAX_BYTES) {
        await this.compact(filePath);
      }
    } catch {
      // Evidence collection must never fail the action it records.
    }
  }

  private async compact(filePath: string): Promise<void> {
    const existing = await readComputerAuditFileTail(filePath, COMPUTER_AUDIT_MAX_BYTES);
    if (existing === null) return;
    const kept: Buffer[] = [];
    let keptBytes = 0;
    let scannedRows = 0;
    for (const { line } of computerAuditTailLines(existing)) {
      if (scannedRows >= COMPUTER_AUDIT_MAX_ENTRIES) break;
      scannedRows += 1;
      if (line.length <= 1) continue;
      if (
        kept.length >= COMPUTER_AUDIT_COMPACT_TO ||
        (kept.length > 0 && keptBytes + line.length > COMPUTER_AUDIT_COMPACT_BYTES)
      ) {
        break;
      }
      kept.push(line);
      keptBytes += line.length;
    }
    const content = Buffer.concat(kept.reverse(), keptBytes);
    const temporaryPath = `${filePath}.tmp`;
    await writeFile(temporaryPath, content, { mode: 0o600 });
    await rename(temporaryPath, filePath);
    this.entries = kept.length;
    this.bytes = content.length;
  }
}
