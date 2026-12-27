import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import * as Readline from "node:readline";

import type {
  DesktopPointedThing,
  DesktopPointingCommand,
  DesktopPointingLook,
  QuickChatPrivateApp,
} from "@synara/contracts";
import {
  isBundleIdentifier,
  MAX_QUICK_CHAT_PRIVATE_APPS,
} from "@synara/shared/quickChatPrivateApps";

import {
  isPathInsideDirectory,
  normalizeAppIconDataUrl,
  normalizeDate,
  normalizeOptionalText,
  readValidatedPendingPng,
} from "./appSnapManager";
import { stopNativeHelper } from "./stopNativeHelper";

const MAX_POINTED_TEXT_CHARS = 1_500;
const MAX_ADDRESS_CHARS = 2_048;
const MAX_LOOK_NAME_CHARS = 32;

type PointedMessage = Omit<DesktopPointedThing, "image"> & {
  readonly image: { readonly path: string; readonly name: string } | null;
};

function normalizeAddress(value: unknown): string | null {
  const text = normalizeOptionalText(value, MAX_ADDRESS_CHARS + 1);
  if (!text || text.length > MAX_ADDRESS_CHARS || !URL.canParse(text)) return null;
  return ["https:", "http:", "file:"].includes(new URL(text).protocol) ? text : null;
}

/** Every field comes from other apps, so none is trusted. */
export function parsePointedMessage(line: string, now: Date): PointedMessage | null {
  let value: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object") return null;
    value = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const id = normalizeOptionalText(value.id, 128);
  if (value.type !== "pointed" || !id) return null;
  const path = normalizeOptionalText(value.path, 4_096);
  const name = normalizeOptionalText(value.name, 240);
  return {
    id,
    capturedAt: normalizeDate(value.capturedAt, now),
    adds: value.adds === true,
    image: path && name ? { path, name } : null,
    imageFailure: normalizeOptionalText(value.imageFailure, 128),
    appName: normalizeOptionalText(value.sourceAppName),
    bundleIdentifier: normalizeOptionalText(value.sourceBundleIdentifier),
    appIconDataUrl: normalizeAppIconDataUrl(value.sourceAppIconDataUrl),
    windowTitle: normalizeOptionalText(value.sourceWindowTitle),
    text: normalizeOptionalText(value.text, MAX_POINTED_TEXT_CHARS),
    pageUrl: normalizeAddress(value.pageUrl),
    linkUrl: normalizeAddress(value.linkUrl),
  };
}

/** The look as the helper's one-line command, or null when the page sent anything else. */
function pointingLookCommand(value: unknown): string | null {
  const look = (value ?? {}) as Partial<Record<keyof DesktopPointingLook, unknown>>;
  if (typeof look.color !== "string" || !/^#[0-9a-f]{6}$/i.test(look.color)) return null;
  const label = (text: unknown) => normalizeOptionalText(text, MAX_LOOK_NAME_CHARS) ?? "";
  return `look ${JSON.stringify({
    color: look.color,
    name: label(look.name),
    privateLabel: label(look.privateLabel),
  } satisfies DesktopPointingLook)}`;
}

export async function privateAppAt(
  appPath: string,
  readBundleId: (infoPlistPath: string) => Promise<string>,
): Promise<QuickChatPrivateApp | null> {
  if (!appPath.endsWith(".app")) return null;
  try {
    const bundleId = (await readBundleId(Path.join(appPath, "Contents", "Info.plist"))).trim();
    return isBundleIdentifier(bundleId) ? { bundleId, name: Path.basename(appPath, ".app") } : null;
  } catch {
    return null;
  }
}

export interface QuickChatPointerOptions {
  readonly available: boolean;
  readonly helperPath: string;
  readonly captureDirectory: string;
  readonly onPointed: (thing: DesktopPointedThing) => void;
  readonly onError?: (message: string) => void;
  readonly spawn?: typeof ChildProcess.spawn;
}

export class QuickChatPointer {
  readonly #options: QuickChatPointerOptions;
  #child: ChildProcess.ChildProcess | null = null;
  #look: string | null = null;

  constructor(options: QuickChatPointerOptions) {
    this.#options = options;
  }

  setActive(active: boolean, privateBundleIds: unknown = []): void {
    if (!active) this.#stop();
    else if (this.#options.available && !this.#child) {
      this.#start(
        Array.isArray(privateBundleIds)
          ? privateBundleIds.filter(isBundleIdentifier).slice(0, MAX_QUICK_CHAT_PRIVATE_APPS)
          : [],
      );
    }
  }

  command(command: DesktopPointingCommand): void {
    this.#child?.stdin?.write(`${command}\n`);
  }

  /** Kept, so pointing that starts later starts in it. */
  setLook(look: unknown): void {
    const command = pointingLookCommand(look);
    if (!command) return;
    this.#look = command;
    this.#child?.stdin?.write(`${command}\n`);
  }

  #start(privateBundleIds: readonly string[]): void {
    // A picture is deleted once it is handed over; one left behind belonged to a run that was cut off.
    FS.rmSync(this.#options.captureDirectory, { recursive: true, force: true });
    const child = (this.#options.spawn ?? ChildProcess.spawn)(
      this.#options.helperPath,
      [
        "--point",
        "--output-dir",
        this.#options.captureDirectory,
        ...privateBundleIds.flatMap((id) => ["--private-bundle-id", id]),
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    this.#child = child;
    // A helper that dies mid-write must not surface as an unhandled EPIPE.
    child.stdin?.on("error", () => undefined);
    if (this.#look) child.stdin?.write(`${this.#look}\n`);
    const lines = Readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    lines.on("line", (line) => {
      const message = parsePointedMessage(line, new Date());
      if (message) void this.#deliver(child, message);
    });
    child.once("error", (error) => {
      if (this.#child === child) this.#child = null;
      this.#options.onError?.(error.message);
    });
    child.once("close", () => {
      // Not restarted: the quick chat works without it, and the next one tries again.
      if (this.#child === child) this.#child = null;
    });
  }

  async #deliver(child: ChildProcess.ChildProcess, message: PointedMessage): Promise<void> {
    const { image, ...thing } = message;
    let picture: DesktopPointedThing["image"] = null;
    if (image && isPathInsideDirectory(this.#options.captureDirectory, image.path)) {
      const path = Path.resolve(image.path);
      try {
        picture = { name: image.name, bytes: new Uint8Array(await readValidatedPendingPng(path)) };
      } catch (error) {
        this.#options.onError?.(error instanceof Error ? error.message : String(error));
      } finally {
        await FS.promises.unlink(path).catch(() => undefined);
      }
    }
    // The quick chat closed, or sent, while the picture was read.
    if (this.#child === child) this.#options.onPointed({ ...thing, image: picture });
  }

  #stop(): void {
    const child = this.#child;
    this.#child = null;
    if (!child) return;
    child.stdin?.end();
    void stopNativeHelper(child, () => child.exitCode !== null || child.signalCode !== null).catch(
      (error: unknown) =>
        this.#options.onError?.(error instanceof Error ? error.message : String(error)),
    );
  }
}
