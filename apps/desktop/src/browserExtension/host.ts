// FILE: browserExtension/host.ts
// Purpose: The desktop-side owner of the extension relay: one controller per app
//          run, started on demand, answering the `synara_browser_*` tool calls the
//          host server sends over its private pipe.
// Layer: Desktop browser extension relay

import { setTimeout as delay } from "node:timers/promises";
import { BrowserPermissions, type PermissionPrompt } from "./permissions.ts";
import * as Path from "node:path";
import type {
  DesktopBrowserExtensionPairing,
  DesktopBrowserExtensionSettings,
  DesktopBrowserExtensionStatus,
} from "@synara/contracts";

import {
  BrowserExtensionController,
  BrowserExtensionError,
  type BrowserExtensionContext,
  type TabSummary,
} from "./controller.ts";
import { BrowserExtensionRelay, relayPaths } from "./relay.ts";
import { raceWithSignal } from "../browserAutomation/cdpRuntime.ts";
import { isJsonObject } from "./wire.ts";
import {
  BROWSER_BATCH_ACTIONS,
  redactBrowserExtensionUrl,
} from "@synara/shared/browserExtensionTools";

export interface BrowserExtensionHostOptions {
  /** The app's data directory; pairings live under `browser-extension/`. */
  readonly dataDir: string;
  readonly prompt?: PermissionPrompt;
  readonly port?: number;
  readonly allowedOrigins?: readonly string[];
  readonly log?: (event: string, fields?: Record<string, unknown>) => void;
}

export interface BrowserExtensionExecuteInput {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly threadId?: string;
  /** Server-resolved workspace of the caller's thread: the only file attach root. */
  readonly workspaceRoot?: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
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

// Redact before crossing the pipe, including the first read folded into open.
// The controller retains the real address for policy checks and URL waits.
function browserResult(value: unknown): unknown {
  if (!isJsonObject(value)) return value;
  const display = (url: string) =>
    url === "about:blank" || !url ? url : redactBrowserExtensionUrl(url);
  if (typeof value.url === "string") value.url = display(value.url);
  if (Array.isArray(value.agentTabs))
    for (const tab of value.agentTabs) {
      if (isJsonObject(tab) && typeof tab.url === "string") tab.url = display(tab.url);
    }
  if (Array.isArray(value.elements))
    for (const item of value.elements) {
      if (isJsonObject(item) && typeof item.href === "string" && display(item.href) !== item.href)
        delete item.href;
    }
  return value;
}

export class BrowserExtensionHost {
  private readonly permissions: BrowserPermissions;
  private readonly relay: BrowserExtensionRelay;
  private controller: BrowserExtensionController | null = null;
  private starting: Promise<void> | null = null;
  private readonly shutdown = new AbortController();
  private stopping: Promise<void> | null = null;

  constructor(options: BrowserExtensionHostOptions) {
    this.permissions = new BrowserPermissions(
      Path.join(options.dataDir, "browser-extension", "grants.json"),
      options.prompt,
    );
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
      this.controller = new BrowserExtensionController(this.relay, this.permissions);
    })().finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  stop(): Promise<void> {
    this.shutdown.abort();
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
    const { pairingPending, browsers, settings } = this.relay.status();
    return {
      pairingPending,
      ...(this.permissions.count ? { permissionCount: this.permissions.count } : {}),
      settings,
      browsers: browsers.map(({ profileId, name, connected }) => ({
        profileId,
        name,
        connected,
      })),
    };
  }

  async connectFirefox(port: number) {
    await this.start();
    return await this.relay.connectFirefox(port);
  }
  clearPermissions() {
    this.permissions.clear();
  }
  async pair(): Promise<DesktopBrowserExtensionPairing> {
    await this.start();
    const { formatted, expiresAt } = await this.relay.mintPairingCode();
    return { formatted, expiresAt, port: this.relay.port };
  }

  revoke(profileId: string): boolean {
    const revoked = this.relay.revoke(profileId);
    if (revoked) {
      this.controller?.forgetRevokedProfile(profileId);
      this.permissions.clear(profileId);
    }
    return revoked;
  }

  /**
   * Writes the person's relay settings through the same store the controller reads,
   * so the guard obeys the new values without waiting for the relay to restart.
   */
  updateSettings(patch: unknown): DesktopBrowserExtensionSettings {
    return this.relay.updateSettings(patch);
  }

  // A paired extension backs off for up to 20 seconds while the app is down.
  // Wait only before dispatch. Replaying tabs.create after a timeout can duplicate tabs.
  private async waitForBrowser(
    signal: AbortSignal,
    remainingMs: number,
    profileId?: string,
  ): Promise<void> {
    if (this.relay.link(profileId)?.isOpen) return;
    const profiles = this.relay.status().browsers;
    if (
      !profiles.length ||
      profiles.some((p) => p.connected) ||
      (profileId && !profiles.some((p) => p.profileId === profileId))
    )
      return;
    await new Promise<void>((resolve, reject) => {
      const unsubscribe = this.relay.subscribe((link) => {
        if (link?.isOpen && (!profileId || profileId === link.profileId)) finish();
      });
      const timer = setTimeout(
        () => finish("The paired browser did not reconnect in time."),
        Math.max(0, Math.min(25_000, remainingMs)),
      );
      const cancel = () => finish("Browser connection cancelled.");
      function finish(message?: string) {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener("abort", cancel);
        if (message) reject(new BrowserExtensionError("ExtensionNotConnected", message));
        else resolve();
      }
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  /** Runs one `synara_browser_*` tool call, bounded by the caller's deadline. */
  async execute(input: BrowserExtensionExecuteInput): Promise<unknown> {
    if (!input.threadId?.trim())
      throw new BrowserExtensionError("TabNotOwned", "A live thread is required.");
    if (
      Object.hasOwn(input.arguments, "tabId") &&
      (!Number.isSafeInteger(input.arguments.tabId) || Number(input.arguments.tabId) < 1)
    )
      throw new BrowserExtensionError("TabNotFound", "Invalid tabId.");
    const deadline = Date.now() + input.timeoutMs;
    const signal = input.signal
      ? AbortSignal.any([input.signal, this.shutdown.signal])
      : this.shutdown.signal;
    signal.throwIfAborted();
    await this.start();
    if (input.name === "synara_browser_open") {
      await this.waitForBrowser(
        signal,
        deadline - Date.now(),
        stringArgument(input.arguments, "profileId")?.trim() ??
          this.controller?.selectedProfile(input.threadId),
      );
    }
    signal.throwIfAborted();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0)
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Browser call timed out before dispatch.",
      );
    const controller = this.controller;
    if (!controller)
      throw new BrowserExtensionError("ExtensionNotConnected", "The relay did not start.");
    const args = input.arguments;
    const actionSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.floor(remainingMs))]);
    const context: BrowserExtensionContext = {
      signal: actionSignal,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
    };
    const work = (async (): Promise<unknown> => {
      switch (input.name) {
        case "synara_browser_status":
          return controller.status(context);
        case "synara_browser_open": {
          const tab = await controller.open(
            {
              profileId:
                args.profileId === undefined
                  ? undefined
                  : (stringArgument(args, "profileId")?.trim() ?? ""),
              id: args.id === undefined ? undefined : (stringArgument(args, "id")?.trim() ?? ""),
              url: stringArgument(args, "url"),
              group: stringArgument(args, "group"),
              keepOpen: booleanArgument(args, "keepOpen"),
            },
            context,
          );
          if (args.read !== true) return tab;
          actionSignal.throwIfAborted();
          // A failed first read must not cause the caller to retry an already committed open.
          try {
            return { ...tab, ...(await controller.read({ tabId: tab.tabId }, context)) };
          } catch (error) {
            actionSignal.throwIfAborted();
            if (error instanceof BrowserExtensionError && error.code !== "BrowserActionFailed")
              throw error;
            return { ...tab, readError: "Tab opened. Call synara_browser_read with this tabId." };
          }
        }
        case "synara_browser_navigate":
        case "synara_browser_back":
        case "synara_browser_forward":
        case "synara_browser_reload": {
          const tabId = numberArgument(args, "tabId");
          if (tabId === undefined || tabId < 1 || !Number.isSafeInteger(tabId)) {
            throw new BrowserExtensionError("TabNotFound", "Name the existing tab to navigate.");
          }

          if (input.name === "synara_browser_navigate") {
            const url = stringArgument(args, "url")?.trim();
            if (!url)
              throw new BrowserExtensionError("BrowserActionFailed", "Supply a URL.", tabId);
            return await controller.navigate({ tabId, url }, context, actionSignal);
          }
          const action = (
            {
              synara_browser_back: "back",
              synara_browser_forward: "forward",
              synara_browser_reload: "reload",
            } as const
          )[input.name];
          return await controller.navigate({ tabId, action }, context, actionSignal);
        }
        case "synara_browser_read":
          return await controller.read(
            {
              tabId: numberArgument(args, "tabId"),
              find: stringArgument(args, "find"),
              diff: booleanArgument(args, "diff"),
              textLimit: numberArgument(args, "textLimit"),
              textOffset: numberArgument(args, "textOffset"),
              elementOffset: numberArgument(args, "elementOffset"),
              elementLimit: numberArgument(args, "elementLimit"),
            },
            context,
          );
        case "synara_browser_wait":
        case "synara_browser_hover":
        case "synara_browser_scroll":
        case "synara_browser_select":
        case "synara_browser_press":
        case "synara_browser_drag": {
          const tabId = numberArgument(args, "tabId");
          if (tabId === undefined || tabId < 1 || !Number.isSafeInteger(tabId)) {
            throw new BrowserExtensionError("TabNotFound", "Name the existing tab to act on.");
          }

          if (input.name === "synara_browser_wait") {
            const text = stringArgument(args, "text");
            const selector = stringArgument(args, "selector");
            const timeoutMs =
              args.timeoutMs === undefined ? 10_000 : numberArgument(args, "timeoutMs");
            const url = stringArgument(args, "url");
            const target = url ? URL.parse(url) : undefined;
            if (
              [text, selector, url].filter(Boolean).length !== 1 ||
              (url &&
                (!target ||
                  !["http:", "https:"].includes(target.protocol) ||
                  target.username ||
                  target.password)) ||
              !timeoutMs ||
              timeoutMs < 100 ||
              timeoutMs > 30_000
            ) {
              throw new BrowserExtensionError(
                "BrowserActionFailed",
                "Supply one of text, selector or an exact HTTP(S) URL without credentials, and a timeout between 100 and 30000 ms.",
                tabId,
              );
            }
            return await controller.read(
              {
                tabId,
                waitFor: { text, selector, url: target?.href, timeoutMs, signal: actionSignal },
              },
              context,
            );
          }
          const ref = stringArgument(args, "ref");
          if (input.name === "synara_browser_scroll") {
            const deltaY = numberArgument(args, "deltaY");
            if (!deltaY || Math.abs(deltaY) > 10000 || (args.ref !== undefined && !ref)) {
              throw new BrowserExtensionError(
                "BrowserActionFailed",
                "Supply a nonzero scroll delta between -10000 and 10000 and optionally a ref.",
                tabId,
              );
            }
            return await controller.act(
              tabId,
              ref ?? "",
              { kind: "scroll", deltaY },
              context,
              actionSignal,
            );
          }
          if (!ref)
            throw new BrowserExtensionError(
              "BrowserActionFailed",
              "Use a ref from synara_browser_read.",
              tabId,
            );
          if (input.name === "synara_browser_hover")
            return await controller.act(tabId, ref, { kind: "hover" }, context, actionSignal);
          if (
            input.name === "synara_browser_select" &&
            args.value === undefined &&
            Array.isArray(args.values) &&
            args.values.length > 0 &&
            args.values.length <= 10 &&
            args.values.every((v) => typeof v === "string")
          )
            return await controller.act(
              tabId,
              ref,
              { kind: "select", value: args.values },
              context,
              actionSignal,
            );
          if (
            input.name === "synara_browser_select" &&
            args.values === undefined &&
            typeof args.value === "string"
          ) {
            return await controller.act(
              tabId,
              ref,
              { kind: "select", value: args.value },
              context,
              actionSignal,
            );
          }
          if (input.name === "synara_browser_press" && typeof args.key === "string") {
            return await controller.act(
              tabId,
              ref,
              { kind: "press", key: args.key },
              context,
              actionSignal,
            );
          }
          const toRef = stringArgument(args, "toRef");
          if (input.name === "synara_browser_drag" && toRef && ref !== toRef) {
            return await controller.act(tabId, ref, { kind: "drag", toRef }, context, actionSignal);
          }
          throw new BrowserExtensionError(
            "BrowserActionFailed",
            `Invalid arguments for ${input.name}.`,
            tabId,
          );
        }
        case "synara_browser_network":
          return await controller.network(
            {
              tabId: numberArgument(args, "tabId"),
              limit: numberArgument(args, "limit"),
              failedOnly: booleanArgument(args, "failedOnly"),
            },
            context,
          );
        case "synara_browser_upload_file": {
          const paths =
            Array.isArray(args.paths) && args.paths.every((path) => typeof path === "string")
              ? args.paths
              : [];
          return await controller.upload(
            {
              tabId: numberArgument(args, "tabId"),
              ref: stringArgument(args, "ref"),
              selector: stringArgument(args, "selector"),
              paths,
              chooser: booleanArgument(args, "chooser"),
            },
            context,
          );
        }
        case "synara_browser_click":
          return await controller.click(
            {
              tabId: numberArgument(args, "tabId"),
              ref: stringArgument(args, "ref"),
              selector: stringArgument(args, "selector"),
              text: stringArgument(args, "text"),
              x: numberArgument(args, "x"),
              y: numberArgument(args, "y"),
            },
            context,
          );
        case "synara_browser_type": {
          const text = typeof args.text === "string" ? args.text : "";
          if (text === "")
            throw new BrowserExtensionError("BrowserActionFailed", "Nothing to type.");
          return await controller.type(
            {
              tabId: numberArgument(args, "tabId"),
              ref: stringArgument(args, "ref"),
              selector: stringArgument(args, "selector"),
              text,
              clear: booleanArgument(args, "clear"),
              submit: booleanArgument(args, "submit"),
            },
            context,
          );
        }
        case "synara_browser_screenshot": {
          // An invalid target must never turn into a screenshot of the whole viewport.
          const { tabId, fullPage, ref, selector, clip, labels } = args;
          if (
            Object.keys(args).some(
              (key) => !["tabId", "fullPage", "ref", "selector", "clip", "labels"].includes(key),
            ) ||
            (tabId !== undefined &&
              (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 1)) ||
            (labels !== undefined && typeof labels !== "boolean") ||
            (labels === true &&
              (fullPage === true ||
                ref !== undefined ||
                selector !== undefined ||
                clip !== undefined)) ||
            (fullPage !== undefined && typeof fullPage !== "boolean") ||
            (ref !== undefined && (typeof ref !== "string" || !ref.trim())) ||
            (selector !== undefined && (typeof selector !== "string" || !selector.trim()))
          ) {
            throw new BrowserExtensionError("BrowserActionFailed", "Invalid screenshot target.");
          }
          return await controller.screenshot(
            { tabId, fullPage, ref, selector, clip, labels },
            context,
          );
        }
        case "synara_browser_handoff":
          return await controller.handoff(
            {
              tabId: numberArgument(args, "tabId"),
              message: stringArgument(args, "message"),
              timeoutMs: numberArgument(args, "timeoutMs"),
              wait: booleanArgument(args, "wait"),
            },
            context,
          );
        case "synara_browser_close_group": {
          const tabs = controller
            .list(context)
            .filter(
              (tab) => tab.profileId === args.profileId && tab.group === args.group && !tab.lent,
            );
          return await controller.closeGroup(tabs, context);
        }
        case "synara_browser_execute":
        case "synara_browser_fill": {
          const interval = numberArgument(args, "intervalMs") ?? 0;
          const steps =
            input.name === "synara_browser_fill" && isJsonObject(args.fields)
              ? Object.entries(args.fields).map(([ref, text]) => ({
                  action: "type",
                  arguments: { ref, text, clear: true },
                }))
              : input.name === "synara_browser_execute"
                ? args.steps
                : undefined;
          if (
            !Number.isSafeInteger(args.tabId) ||
            interval < 0 ||
            interval > 2000 ||
            !Array.isArray(steps) ||
            !steps.length ||
            steps.length > 10
          )
            throw new BrowserExtensionError(
              "BrowserActionFailed",
              "Supply a tab and 1 to 10 actions.",
            );
          const results: unknown[] = [];
          for (const step of steps) {
            if (
              !isJsonObject(step) ||
              !isJsonObject(step.arguments) ||
              typeof step.action !== "string" ||
              !BROWSER_BATCH_ACTIONS.includes(step.action)
            )
              throw new BrowserExtensionError(
                "BrowserActionFailed",
                "Invalid step after " + results.length + " actions.",
              );
            if (results.length && interval)
              await delay(interval, undefined, { signal: actionSignal });
            try {
              results.push(
                await this.execute({
                  ...input,
                  name: "synara_browser_" + step.action,
                  arguments: { ...step.arguments, tabId: args.tabId },
                  signal: actionSignal,
                  timeoutMs: deadline - Date.now(),
                }),
              );
            } catch (error) {
              if (actionSignal.aborted) throw error;
              return {
                completed: results.length,
                results,
                failedStep: results.length + 1,
                error:
                  error instanceof BrowserExtensionError
                    ? error.message
                    : "Step failed. Check the page before continuing.",
              };
            }
          }
          return { completed: results.length, results };
        }
        case "synara_browser_popup":
        case "synara_browser_dialog":
        case "synara_browser_screenshot_diff":
        case "synara_browser_recording":
        case "synara_browser_pdf":
        case "synara_browser_console":
        case "synara_browser_demonstrate":
        case "synara_browser_emulate":
        case "synara_browser_eval":
        case "synara_browser_webmcp": {
          const tabId = numberArgument(args, "tabId");
          if (!tabId) throw new BrowserExtensionError("TabNotFound", "Choose the tab to act on.");
          return await controller.advanced(tabId, input.name, args, context);
        }
        case "synara_browser_close":
          return await controller.close({ tabId: numberArgument(args, "tabId") }, context);
        default:
          throw new BrowserExtensionError(
            "BrowserActionFailed",
            `Unknown Synara Browser tool: ${input.name}`,
          );
      }
    })();
    return browserResult(
      await raceWithSignal(
        work,
        actionSignal,
        () =>
          new BrowserExtensionError(
            "BrowserActionFailed",
            actionSignal.reason?.name === "TimeoutError"
              ? `${input.name} timed out. Check the tab before retrying.`
              : `${input.name} was cancelled.`,
          ),
      ),
    );
  }

  list(threadId?: string): readonly TabSummary[] {
    return this.controller?.list(threadId ? { threadId } : {}) ?? [];
  }
}
