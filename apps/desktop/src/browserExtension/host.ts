// FILE: browserExtension/host.ts
// Purpose: The desktop-side owner of the extension relay: one controller per app
//          run, started on demand, answering the `browser_ext_*` tool calls the
//          host server sends over its private pipe.
// Layer: Desktop browser extension relay

import * as Path from "node:path";
import type {
  DesktopBrowserExtensionPairing,
  DesktopBrowserExtensionStatus,
} from "@synara/contracts";

import {
  BrowserExtensionController,
  BrowserExtensionError,
  type BrowserExtensionContext,
  type TabSummary,
} from "./controller.ts";
import { BrowserExtensionRelay, relayPaths } from "./relay.ts";

export interface BrowserExtensionHostOptions {
  /** The app's data directory; pairings live under `browser-extension/`. */
  readonly dataDir: string;
  readonly port?: number;
  readonly allowedOrigins?: readonly string[];
  readonly log?: (event: string, fields?: Record<string, unknown>) => void;
}

export interface BrowserExtensionExecuteInput {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly threadId?: string;
  readonly timeoutMs: number;
}

function stringArgument(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function numberArgument(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function booleanArgument(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}

export class BrowserExtensionHost {
  private readonly relay: BrowserExtensionRelay;
  private controller: BrowserExtensionController | null = null;
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;

  constructor(options: BrowserExtensionHostOptions) {
    this.relay = new BrowserExtensionRelay({
      dataDir: Path.join(options.dataDir, "browser-extension"),
      ...(options.port === undefined ? {} : { port: options.port }),
      ...(options.allowedOrigins === undefined ? {} : { allowedOrigins: options.allowedOrigins }),
      ...(options.log === undefined ? {} : { log: options.log }),
    });
  }

  /** The relay's bound port, once started: what the extension's options page needs. */
  get port(): number | null {
    return this.relay.running ? this.relay.port : null;
  }

  get dataDir(): string {
    return Path.dirname(this.relay.paths.pairings);
  }

  get paths(): { readonly pairings: string; readonly settings: string } {
    return relayPaths(this.dataDir);
  }

  /** Starts the relay lazily; a failure is reported to the caller, never swallowed. */
  async start(): Promise<void> {
    if (this.stopping) {
      throw new BrowserExtensionError("ExtensionNotConnected", "The relay is shutting down.");
    }
    if (this.controller) return;
    if (this.starting) return await this.starting;
    this.starting = (async () => {
      await this.relay.start();
      this.controller = new BrowserExtensionController(this.relay);
    })().finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  stop(): Promise<void> {
    this.stopping ??= this.dispose();
    return this.stopping;
  }

  private async dispose(): Promise<void> {
    await this.starting?.catch(() => undefined);
    this.controller?.dispose();
    this.controller = null;
    await this.relay.stop();
  }

  status(): unknown {
    if (!this.controller)
      return { relay: "stopped", connected: false, browsers: [], agentTabs: [] };
    return this.controller.status();
  }

  getPairingStatus(): DesktopBrowserExtensionStatus {
    const { pairingPending, browsers } = this.relay.status();
    return {
      pairingPending,
      browsers: browsers.map(({ profileId, name, profileName, connected }) => ({
        profileId,
        name: profileName || name,
        connected,
      })),
    };
  }

  async pair(): Promise<DesktopBrowserExtensionPairing> {
    await this.start();
    const { formatted, expiresAt } = await this.relay.mintPairingCode();
    return { formatted, expiresAt, port: this.relay.port };
  }

  revoke(profileId: string): boolean {
    const revoked = this.relay.revoke(profileId);
    if (revoked) this.controller?.forgetRevokedProfile(profileId);
    return revoked;
  }

  updateSettings(patch: unknown): unknown {
    return this.relay.running ? this.relay.updateSettings(patch) : null;
  }

  /** Runs one `browser_ext_*` tool call, bounded by the caller's deadline. */
  async execute(input: BrowserExtensionExecuteInput): Promise<unknown> {
    await this.start();
    const controller = this.controller;
    if (!controller)
      throw new BrowserExtensionError("ExtensionNotConnected", "The relay did not start.");
    const args = input.arguments;
    const context: BrowserExtensionContext = input.threadId ? { threadId: input.threadId } : {};
    const work = (async (): Promise<unknown> => {
      switch (input.name) {
        case "browser_ext_status":
          return controller.status();
        case "browser_ext_open":
          return await controller.open(
            {
              ...(stringArgument(args, "url") === undefined
                ? {}
                : { url: stringArgument(args, "url") }),
              ...(stringArgument(args, "group") === undefined
                ? {}
                : { group: stringArgument(args, "group") }),
              ...(booleanArgument(args, "keepOpen") === undefined
                ? {}
                : { keepOpen: booleanArgument(args, "keepOpen") }),
            },
            context,
          );
        case "browser_ext_read":
          return await controller.read(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
              ...(numberArgument(args, "textLimit") === undefined
                ? {}
                : { textLimit: numberArgument(args, "textLimit") }),
              ...(numberArgument(args, "elementLimit") === undefined
                ? {}
                : { elementLimit: numberArgument(args, "elementLimit") }),
            },
            context,
          );
        case "browser_ext_click":
          return await controller.click(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
              ...(stringArgument(args, "ref") === undefined
                ? {}
                : { ref: stringArgument(args, "ref") }),
              ...(stringArgument(args, "selector") === undefined
                ? {}
                : { selector: stringArgument(args, "selector") }),
              ...(stringArgument(args, "text") === undefined
                ? {}
                : { text: stringArgument(args, "text") }),
            },
            context,
          );
        case "browser_ext_type": {
          const text = typeof args.text === "string" ? args.text : "";
          if (text === "")
            throw new BrowserExtensionError("BrowserActionFailed", "Nothing to type.");
          return await controller.type(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
              ...(stringArgument(args, "ref") === undefined
                ? {}
                : { ref: stringArgument(args, "ref") }),
              ...(stringArgument(args, "selector") === undefined
                ? {}
                : { selector: stringArgument(args, "selector") }),
              text,
              ...(booleanArgument(args, "clear") === undefined
                ? {}
                : { clear: booleanArgument(args, "clear") }),
              ...(booleanArgument(args, "submit") === undefined
                ? {}
                : { submit: booleanArgument(args, "submit") }),
            },
            context,
          );
        }
        case "browser_ext_screenshot":
          return await controller.screenshot(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
              ...(booleanArgument(args, "fullPage") === undefined
                ? {}
                : { fullPage: booleanArgument(args, "fullPage") }),
            },
            context,
          );
        case "browser_ext_handoff":
          return await controller.handoff(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
              ...(stringArgument(args, "message") === undefined
                ? {}
                : { message: stringArgument(args, "message") }),
              ...(numberArgument(args, "timeoutMs") === undefined
                ? {}
                : { timeoutMs: numberArgument(args, "timeoutMs") }),
              ...(booleanArgument(args, "wait") === undefined
                ? {}
                : { wait: booleanArgument(args, "wait") }),
            },
            context,
          );
        case "browser_ext_close":
          return await controller.close(
            {
              ...(numberArgument(args, "tabId") === undefined
                ? {}
                : { tabId: numberArgument(args, "tabId") }),
            },
            context,
          );
        default:
          throw new BrowserExtensionError(
            "BrowserActionFailed",
            `Unknown Synara Browser tool: ${input.name}`,
          );
      }
    })();
    return await this.bound(work, input.timeoutMs, input.name);
  }

  /** A call that outlives its budget fails as a timeout; the browser keeps working. */
  private async bound<T>(work: Promise<T>, timeoutMs: number, name: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new BrowserExtensionError(
              "BrowserActionFailed",
              `${name} did not finish within ${Math.round(timeoutMs / 1000)}s.`,
            ),
          ),
        Math.max(1_000, timeoutMs),
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  list(threadId?: string): readonly TabSummary[] {
    return this.controller?.list(threadId ? { threadId } : {}) ?? [];
  }
}
