// FILE: browserExtension/downloads.ts
// Purpose: What a tab downloaded while the agent drove it. Chrome reports each
//          download as it begins and as it progresses; this keeps a bounded,
//          per-tab record so an action can answer with the files it produced
//          instead of leaving them somewhere the agent cannot name.
// Layer: Desktop browser extension relay

import { mkdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

const MAX_DOWNLOADS_PER_TAB = 20;
const DOWNLOAD_SETTLE_MS = 15_000;

export type DownloadState = "inProgress" | "completed" | "canceled";

export interface DownloadRecord {
  readonly name: string;
  readonly state: DownloadState;
  readonly bytes: number;
  readonly path?: string;
}

interface MutableDownload {
  name: string;
  state: DownloadState;
  bytes: number;
  path: string | undefined;
}

function state(value: unknown): DownloadState {
  return value === "completed" || value === "canceled" ? value : "inProgress";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/**
 * Where this thread's downloads land: its own workspace, never the person's
 * Downloads. This is the one directory the adapter writes to, so it is proved the
 * way an attach path is: the real workspace, a real directory, and containment.
 * A `downloads` symlink out of the workspace would otherwise redirect every file
 * the agent saves, so an unprovable directory is no directory at all.
 */
export async function downloadDirectory(root: unknown): Promise<string | null> {
  if (typeof root !== "string" || !isAbsolute(root)) return null;
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null) return null;
  const directory = join(realRoot, "downloads");
  // Not recursive: an existing entry — a file, or a link — must not be followed.
  await mkdir(directory, { mode: 0o700 }).catch(() => undefined);
  const real = await realpath(directory).catch(() => null);
  if (real === null) return null;
  const inside = relative(realRoot, real);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return null;
  const info = await stat(real).catch(() => null);
  return info?.isDirectory() === true ? real : null;
}

/**
 * Records the events Chrome sends for `Browser.downloadWillBegin` and
 * `Browser.downloadProgress`. URLs are never stored: the record is what the
 * agent may see, and a download URL can carry a session token.
 */
export class DownloadTracker {
  private readonly byTab = new Map<number, Map<string, MutableDownload>>();

  record(tabId: number, method: string, params: Record<string, unknown>): void {
    if (typeof params.guid !== "string") return;
    let records = this.byTab.get(tabId);
    if (!records) {
      records = new Map<string, MutableDownload>();
      this.byTab.set(tabId, records);
    }
    let entry = records.get(params.guid);
    if (method === "Browser.downloadWillBegin") {
      if (records.size >= MAX_DOWNLOADS_PER_TAB) {
        const oldest = records.keys().next().value;
        if (oldest !== undefined) records.delete(oldest);
      }
      entry = {
        name:
          typeof params.suggestedFilename === "string" && params.suggestedFilename !== ""
            ? params.suggestedFilename
            : "download",
        state: "inProgress",
        bytes: 0,
        path: undefined,
      };
      records.set(params.guid, entry);
      return;
    }
    if (!entry) return;
    entry.state = state(params.state);
    entry.bytes = count(params.receivedBytes);
    if (typeof params.filePath === "string" && params.filePath !== "") entry.path = params.filePath;
  }

  /** A marker to report the downloads one action started, not earlier ones. */
  begin(tabId: number): number {
    return this.byTab.get(tabId)?.size ?? 0;
  }

  /** True while any download this tab started after `ticket` is still running. */
  pending(tabId: number, ticket: number): boolean {
    const records = [...(this.byTab.get(tabId)?.values() ?? [])].slice(ticket);
    return records.some((record) => record.state === "inProgress");
  }

  since(tabId: number, ticket: number): readonly DownloadRecord[] {
    return [...(this.byTab.get(tabId)?.values() ?? [])].slice(ticket).map((record) => ({
      name: record.name,
      state: record.state,
      bytes: record.bytes,
      ...(record.path === undefined ? {} : { path: record.path }),
    }));
  }

  async settled(
    tabId: number,
    ticket: number,
    sleep: (ms: number) => Promise<void>,
    timeoutMs = DOWNLOAD_SETTLE_MS,
  ): Promise<readonly DownloadRecord[]> {
    const deadline = Date.now() + timeoutMs;
    while (this.pending(tabId, ticket) && Date.now() < deadline) {
      await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    return this.since(tabId, ticket);
  }

  forget(tabId: number): void {
    this.byTab.delete(tabId);
  }
}
