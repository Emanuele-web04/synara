// FILE: browserExtension/controller.ts
// Purpose: What an agent may do with the person's own browser: open agent-owned
//          tabs, read them, click and type in them, take a screenshot, and hand a
//          login or payment back to the person. Owns tab ownership, the site guard
//          and idle cleanup; every call is answered with the tab it acted on.
// Layer: Desktop browser extension relay

import { setTimeout as delay } from "node:timers/promises";

import {
  type ElementAction,
  type PageCondition,
  actOnElement,
  captureScreenshot,
  clickElement,
  currentPage,
  navigate,
  readPage,
  typeInto,
  uploadFiles,
  uploadFromChooser,
  waitForLoad,
  type CdpLink,
  type PageRead,
  type ScreenshotOptions,
} from "./cdp.ts";
import { TabRecovery } from "./recovery.ts";
import * as Path from "node:path";
import { performAdvanced, permissionByTool } from "./advanced.ts";
import { compareScreenshots, labelViewport } from "./media.ts";
import type { BrowserPermissions } from "./permissions.ts";
import { DownloadTracker, type DownloadRecord } from "./downloads.ts";
import { ExtensionRpcError, type ExtensionLink } from "./link.ts";
import { resolveGrantedUploads } from "./uploads.ts";
import { decideSite } from "./settings.ts";
import type { BrowserExtensionRelay } from "./relay.ts";

export type BrowserExtensionErrorCode =
  | "ExtensionNotConnected"
  | "ExtensionNotPaired"
  | "ExtensionIncompatible"
  | "SiteBlocked"
  | "TabNotFound"
  | "TabNotOwned"
  | "HandoffTimeout"
  | "HandoffRequired"
  | "BrowserActionFailed";

export class BrowserExtensionError extends Error {
  readonly code: BrowserExtensionErrorCode;
  readonly tabId?: number;

  constructor(code: BrowserExtensionErrorCode, message: string, tabId?: number) {
    super(message);
    this.name = "BrowserExtensionError";
    this.code = code;
    if (tabId !== undefined) this.tabId = tabId;
  }
}

export interface BrowserExtensionContext {
  readonly signal?: AbortSignal;
  readonly threadId?: string;
  /** The caller thread's workspace: the only directory files may be attached from. */
  readonly workspaceRoot?: string;
}

interface OpenTabInput {
  readonly profileId?: string | undefined;
  readonly id?: string | undefined;
  readonly url?: string | undefined;
  readonly group?: string | undefined;
  readonly keepOpen?: boolean | undefined;
}

export interface AgentTab {
  mainFrameId?: string;
  readonly id?: string | undefined;
  readonly tabId: number;
  readonly profileId: string;
  readonly group: string;
  keepOpen: boolean;
  readonly openedAt: number;
  actedAt?: number;
  uploading?: boolean;
  baseline?: { threadId: string | undefined; url: string; data: string };
  previous?: { threadId: string | undefined; key: string; page: PageRead };
  /** A handoff released the debugger; the tab is still ours and re-attaches on the next action. */
  detached: boolean;
  /** Held by the person until they press Continue, including after a timeout. */
  paused: boolean;
  /** True for a pre-existing tab the person lent from the browser toolbar. */
  lent: boolean;
  pendingHandoffId: string | null;
  lastUsedAt: number;
  url: string;
  title: string;
  readonly threadIds: Set<string>;
}

export interface TabSummary {
  readonly id?: string | undefined;
  readonly tabId: number;
  readonly url: string;
  readonly title: string;
  readonly group: string;
  readonly profileId: string;
  readonly lent: boolean;
}

interface ActionResult extends TabSummary {
  readonly popup?: { readonly owned: false; readonly note: string };
  /** Download metadata observed on this tab during the action. */
  readonly downloads?: readonly DownloadRecord[];
  readonly urlChanged: boolean;
  readonly loading: boolean;
}

export type HandoffStop = "continue" | "timeout" | "closed" | "disconnected" | "cancelled";

/** One request the tab made. Never headers, bodies, cookies or a raw URL. */
export interface NetworkRequest {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly failure?: string;
  readonly durationMs: number;
  readonly resourceType?: string;
  readonly mimeType?: string;
  readonly bytes?: number;
  readonly fromCache?: boolean;
}

interface PendingHandoff {
  readonly message: string;
  readonly tab: AgentTab;
  readonly settle: (stop: HandoffStop) => void;
  readonly timer: NodeJS.Timeout;
}

const HANDOFF_DEFAULT_TIMEOUT_MS = 5 * 60_000;
const CLEANUP_INTERVAL_MS = 60_000;
const DEFAULT_GROUP = "Agents";

function describeError(error: unknown): string {
  if (error instanceof BrowserExtensionError) return error.message;
  if (error instanceof ExtensionRpcError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

function toBrowserActionError(error: unknown, tabId: number): BrowserExtensionError {
  return error instanceof BrowserExtensionError
    ? error
    : new BrowserExtensionError("BrowserActionFailed", describeError(error), tabId);
}

function optionalPageResult(error: unknown): undefined {
  if (error instanceof BrowserExtensionError) throw error;
  return undefined;
}

export class BrowserExtensionController {
  private readonly recovery: TabRecovery;
  private readonly relay: BrowserExtensionRelay;
  private readonly threadProfiles = new Map<string, string>();
  private readonly tabs = new Map<number, AgentTab>();
  private readonly opening = new Set<string>();
  // A disconnected tab is never actionable. Restore its thread ownership only
  // after the same browser explicitly announces it on the new connection.
  private readonly disconnected = new Map<string, Map<number, AgentTab>>();
  private readonly handoffs = new Map<string, PendingHandoff>();
  private readonly downloads = new DownloadTracker();
  private handoffCounter = 0;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeEvents: () => void;

  constructor(
    relay: BrowserExtensionRelay,
    private readonly permissions?: BrowserPermissions,
  ) {
    this.relay = relay;
    this.recovery = new TabRecovery(
      Path.join(Path.dirname(relay.paths.pairings), "tab-recovery.key"),
    );
    this.unsubscribe = relay.subscribe((link) => {
      if (link === null) this.onLinkLost();
    });
    this.unsubscribeEvents = relay.onLinkEvent((link, event) => this.onEvent(link, event));
  }

  private onEvent(
    link: ExtensionLink,
    event: { readonly method: string; readonly params: Record<string, unknown> },
  ): void {
    if (event.method === "unpair") {
      // Only the active connection may forget its own pairing.
      if (this.relay.link(link.profileId) === link) {
        this.relay.revoke(link.profileId);
        this.forgetRevokedProfile(link.profileId);
        this.permissions?.clear(link.profileId);
      }
      return;
    }
    if (event.method === "ready") {
      this.disconnected.delete(link.profileId);
      return;
    }
    const tabId = typeof event.params.tabId === "number" ? event.params.tabId : undefined;
    if (event.method === "pageStatus") {
      const handoffId = event.params.handoffId;
      if (typeof handoffId !== "string" || this.relay.link(link.profileId) !== link) return;
      const handoff = this.handoffs.get(handoffId);
      if (!handoff || handoff.tab.tabId !== tabId || handoff.tab.profileId !== link.profileId)
        return;
      if (event.params.state === "attached") this.finishHandoff(handoffId, "continue");
      if (event.params.state === "navigated") {
        // A login can redirect through a blocked provider. Keep the tab paused
        // and only restore the card once an allowed document has landed.
        void this.showHandoff(link, handoffId).catch(() => undefined);
      }
      return;
    }
    if (tabId === undefined) return;
    if (event.method === "debugger.event") {
      const cdpMethod = event.params.method;
      const cdpParams = event.params.params;
      if (
        typeof cdpMethod === "string" &&
        cdpMethod.startsWith("Page.download") &&
        this.tabs.get(tabId)?.profileId === link.profileId
      ) {
        this.downloads.record(
          tabId,
          cdpMethod,
          typeof cdpParams === "object" && cdpParams !== null
            ? (cdpParams as Record<string, unknown>)
            : {},
        );
      }
      return;
    }
    if (event.method === "debugger.attached") {
      const existing = this.tabs.get(tabId);
      if (existing && existing.profileId !== link.profileId) return;
      const previous = this.disconnected.get(link.profileId)?.get(tabId);
      if (event.params.agent === false) {
        this.trackLentTab(link, tabId, existing);
      } else if (!existing && previous && !previous.lent) {
        this.tabs.set(tabId, previous);
      } else if (!existing && event.params.agent === true) {
        const token = this.relay.pairing.tokenFor(link.profileId);
        const url = event.params.url;
        const grant =
          token &&
          this.recovery.recover(
            token,
            link.tabIds.toBrowser(link.profileId, tabId),
            event.params.grant,
          );
        if (grant && typeof url === "string" && decideSite(this.settings, url).allowed) {
          const { id, group, openedAt, threadId } = grant;
          this.tabs.set(tabId, {
            id,
            group,
            openedAt,
            threadIds: new Set([threadId]),
            profileId: link.profileId,
            tabId,
            url,
            title: "",
            paused: false,
            detached: false,
            lent: false,
            keepOpen: event.params.keepOpen === true,
            pendingHandoffId: null,
            lastUsedAt: Date.now(),
          });
          this.ensureCleanup();
          return;
        }
        // No valid grant. Detach without closing the person's page.
        void link.call("debugger.detach", { tabId, keep: false }).catch(() => undefined);
      }
      return;
    }
    const tab = this.tabs.get(tabId);
    if (tab?.profileId !== link.profileId) return;
    if (event.method === "tabs.removed") {
      this.endHandoffsFor(tabId, "closed");
      this.tabs.delete(tabId);
      this.downloads.forget(tabId);
      return;
    }
    if (event.method === "debugger.detached") {
      if (event.params.keep === true) tab.detached = true;
      else {
        this.endHandoffsFor(tabId, "closed");
        this.tabs.delete(tabId);
        this.downloads.forget(tabId);
      }
    }
  }

  dispose(): void {
    this.unsubscribe();
    this.unsubscribeEvents();
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
    for (const handoff of this.handoffs.values()) {
      clearTimeout(handoff.timer);
      handoff.settle("disconnected");
    }
    this.handoffs.clear();
  }

  private get settings() {
    return this.relay.settings.get();
  }

  private link(profileId?: string): ExtensionLink {
    const link = this.relay.link(profileId);
    if (!link) {
      throw new BrowserExtensionError(
        "ExtensionNotConnected",
        "The selected browser profile is disconnected. Reconnect it in Synara Browser settings.",
      );
    }
    if (!link.compatible) {
      throw new BrowserExtensionError(
        "ExtensionIncompatible",
        "The Synara Browser extension is out of date; update it on the extensions page.",
      );
    }
    return link;
  }

  /** Keeps the idle sweep alive while any agent tab exists. */
  private ensureCleanup(): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => void this.sweepIdle(), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  private onLinkLost(): void {
    for (const [id, tab] of this.tabs) {
      if (this.relay.link(tab.profileId)) continue;
      this.endHandoffsFor(id, "disconnected");
      this.tabs.delete(id);
      this.downloads.forget(id);
      if (tab.lent) continue;
      const pending = this.disconnected.get(tab.profileId) ?? new Map<number, AgentTab>();
      pending.set(id, tab);
      this.disconnected.set(tab.profileId, pending);
    }
  }

  private trackLentTab(link: ExtensionLink, tabId: number, existing: AgentTab | undefined): void {
    const now = Date.now();
    const tab =
      existing ??
      ({
        tabId,
        profileId: link.profileId,
        group: "Lent",
        keepOpen: true,
        openedAt: now,
        lastUsedAt: now,
        detached: false,
        paused: false,
        pendingHandoffId: null,
        url: "",
        title: "",
        threadIds: new Set<string>(),
        lent: true,
      } satisfies AgentTab);
    tab.lent = true;
    if (!existing) this.tabs.set(tabId, tab);
    void link
      .call<{ url?: string }>("tabs.inspect", { tabId })
      .then((location) => {
        if (this.tabs.get(tabId) === tab && typeof location?.url === "string") {
          tab.url = location.url;
        }
      })
      .catch(() => undefined);
  }

  forgetRevokedProfile(profileId: string): void {
    this.disconnected.delete(profileId);
    for (const [tabId, tab] of this.tabs) {
      if (tab.profileId !== profileId) continue;
      this.endHandoffsFor(tabId, "closed");
      this.downloads.forget(tabId);
      this.tabs.delete(tabId);
    }
  }

  async sweepIdle(): Promise<void> {
    const idleMinutes = this.settings.idleMinutes;
    if (idleMinutes <= 0) return;
    const deadline = Date.now() - idleMinutes * 60_000;
    for (const tab of this.tabs.values()) {
      if (
        tab.lent ||
        tab.keepOpen ||
        tab.paused ||
        tab.pendingHandoffId !== null ||
        tab.lastUsedAt > deadline
      )
        continue;
      const link = this.relay.link(tab.profileId);
      if (!link) continue;
      try {
        await link.call("tabs.remove", { tabId: tab.tabId });
      } catch {
        // A timeout is not a confirmed closure. Removal and disconnect events
        // retire the tab independently if Chrome has already dropped it.
        continue;
      }
      if (this.tabs.get(tab.tabId) === tab) {
        this.downloads.forget(tab.tabId);
        this.tabs.delete(tab.tabId);
      }
    }
  }

  private touch(tab: AgentTab, context: BrowserExtensionContext): void {
    tab.lastUsedAt = Date.now();
    if (context.threadId) tab.threadIds.add(context.threadId);
    this.ensureCleanup();
  }

  /** The tab an agent names, or the only agent tab it may act on without naming one. */
  private ownedTab(tabId: number | undefined, context: BrowserExtensionContext): AgentTab {
    if (tabId === undefined) {
      const candidates = [...this.tabs.values()].filter(
        (tab) => context.threadId === undefined || tab.lent || tab.threadIds.has(context.threadId),
      );
      const only = candidates.length === 1 ? candidates[0] : undefined;
      if (!only) {
        throw new BrowserExtensionError(
          "TabNotFound",
          candidates.length === 0
            ? "No agent tab is open in the browser; open one first."
            : "Several agent tabs are open; name the tab to act on.",
        );
      }
      only.lastUsedAt = Date.now();
      return only;
    }
    const tab = this.tabs.get(tabId);
    if (
      !tab ||
      (!tab.lent && context.threadId !== undefined && !tab.threadIds.has(context.threadId))
    ) {
      throw new BrowserExtensionError(
        "TabNotOwned",
        `Tab ${tabId} is not an agent tab this thread opened; Synara only drives tabs it opened or that were lent to it.`,
        tabId,
      );
    }
    tab.lastUsedAt = Date.now();
    return tab;
  }

  private assertSite(url: string, tabId?: number): void {
    const decision = decideSite(this.settings, url);
    if (!decision.allowed) throw new BrowserExtensionError("SiteBlocked", decision.reason, tabId);
  }

  private async assertCurrentTabSite(link: ExtensionLink, tabId: number) {
    const location = await link
      .call<{ url?: string; pendingUrl?: string; hasUnownedPopup?: boolean }>("tabs.inspect", {
        tabId,
      })
      .catch((error: unknown) => {
        throw toBrowserActionError(error, tabId);
      });
    const urls = [location?.url, location?.pendingUrl].filter(
      (url): url is string => typeof url === "string" && url !== "",
    );
    if (urls.length === 0) {
      throw new BrowserExtensionError(
        "SiteBlocked",
        "The browser did not report the tab address.",
        tabId,
      );
    }
    for (const url of urls) {
      if (url !== "about:blank") this.assertSite(url, tabId);
    }
    return location;
  }

  /**
   * The person has the tab. Nothing may read, capture or change it until they
   * press Continue: the screen holds what they are typing into it, which is
   * usually a password or a one-time code. Called on every page verb and again
   * immediately before every command, so a handoff that starts while another
   * call is in flight still stops that call.
   */
  private assertPageAvailable(tab: AgentTab): void {
    if (!tab.paused) return;
    throw new BrowserExtensionError(
      "HandoffRequired",
      `Tab ${tab.tabId} is with the person, so Synara will not read or change it. Call synara_browser_handoff again when they press Continue.`,
      tab.tabId,
    );
  }

  private guardedCdp(
    link: ExtensionLink,
    owner: AgentTab,
    signal?: AbortSignal,
    origin?: string,
  ): CdpLink {
    const check = (tabId = owner.tabId) => {
      signal?.throwIfAborted();
      this.assertPageAvailable(owner);
      if (
        this.tabs.get(tabId) !== owner ||
        owner.detached ||
        this.relay.link(owner.profileId) !== link
      )
        throw new BrowserExtensionError(
          "TabNotOwned",
          "This tab is no longer under agent control.",
          tabId,
        );
    };
    return {
      frameCache: owner,
      readSnapshot: async (expression) => {
        if (
          !owner.mainFrameId ||
          !link.profile.capabilities.has("read-page") ||
          !decideSite(this.settings, owner.url).allowed
        )
          return undefined;
        const url = owner.url;
        check();
        const result = await link.call<{ page: PageRead } | { changed: true }>(
          "debugger.readPage",
          { tabId: owner.tabId, url, frameId: owner.mainFrameId, expression },
        );
        check();
        if ("changed" in result) {
          delete owner.mainFrameId;
          return undefined;
        }
        return result.page;
      },
      sendCdp: async <T>(
        tabId: number,
        method: string,
        params?: Record<string, unknown>,
        timeoutMs?: number,
      ) => {
        check(tabId);
        const location = await this.assertCurrentTabSite(link, tabId);
        if (
          origin &&
          (!location.url ||
            new URL(location.url).origin !== origin ||
            (location.pendingUrl && location.pendingUrl !== location.url))
        )
          throw new Error("The approved site changed.");
        check(tabId);
        const result = await link.sendCdp<T>(tabId, method, params, timeoutMs);
        if (origin) check(tabId);
        return result;
      },
    };
  }

  private async attach(link: ExtensionLink, tabId: number): Promise<void> {
    await this.assertCurrentTabSite(link, tabId);
    await link.call("debugger.attach", { tabId, agent: true });
  }

  /**
   * Every action re-attaches a tab a handoff released. The model never has to know
   * a second verb: it names the tab, and the tab it still owns is driven.
   */
  private async ensureAttached(link: ExtensionLink, tab: AgentTab): Promise<void> {
    this.assertPageAvailable(tab);
    if (!tab.detached) return;
    try {
      await this.attach(link, tab.tabId);
      tab.detached = false;
    } catch (error) {
      if (error instanceof BrowserExtensionError) throw error;
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        `Could not pick tab ${tab.tabId} back up after the handoff: ${describeError(error)}`,
        tab.tabId,
      );
    }
  }

  // Browser.setDownloadBehavior would redirect unrelated personal downloads.
  private async withDownloads<T extends ActionResult>(
    tab: AgentTab,
    work: () => Promise<T>,
  ): Promise<T> {
    const ticket = this.downloads.begin();
    const result = await work();
    const downloads = await this.downloads.settled(tab.tabId, ticket, (ms) => delay(ms));
    return downloads.length === 0 ? result : { ...result, downloads };
  }

  /**
   * Attaches files the thread workspace already holds to the field the page uses.
   * The paths are resolved here against that workspace: a path anywhere else is
   * an error to the agent, never a fallback to some other directory.
   */
  async upload(
    input: {
      readonly tabId?: number | undefined;
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly paths: readonly string[];
      readonly chooser?: boolean | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<ActionResult & { readonly files: readonly string[] }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    if (input.ref === undefined && input.selector === undefined) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Name the file input to attach to.",
        tab.tabId,
      );
    }
    this.assertPageAvailable(tab);
    const files = await resolveGrantedUploads(context.workspaceRoot, input.paths).catch(
      (error: unknown) => {
        throw new BrowserExtensionError("BrowserActionFailed", describeError(error), tab.tabId);
      },
    );
    await this.ensureAttached(link, tab);
    const cdp = this.guardedCdp(link, tab, context.signal);
    if (tab.uploading)
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "An upload is in progress.",
        tab.tabId,
      );
    tab.uploading = true;
    const target = { ref: input.ref, selector: input.selector };
    const paths = files.map((file) => file.path);
    const applied = await (
      input.chooser
        ? uploadFromChooser(
            cdp,
            this.guardedCdp(link, tab),
            link,
            tab.tabId,
            target,
            paths,
            context.signal,
          )
        : uploadFiles(cdp, tab.tabId, target, paths)
    )
      .catch((error: unknown) => {
        throw toBrowserActionError(error, tab.tabId);
      })
      .finally(() => {
        delete tab.uploading;
      });
    const result = await this.actionResult(link, tab, context, await currentPage(cdp, tab.tabId));
    return { ...result, files: applied.names };
  }

  status(context: BrowserExtensionContext = {}) {
    const { relay, connected, browsers } = this.relay.status();
    const profileId = this.selectedProfile(context.threadId);
    return {
      relay,
      connected,
      browsers,
      ...(profileId ? { selectedProfileId: profileId } : {}),
      agentTabs: this.list(context),
    };
  }

  selectedProfile(threadId?: string) {
    return (
      (threadId && this.threadProfiles.get(threadId)) ??
      this.settings.preferredProfileId ??
      undefined
    );
  }

  async open(
    input: OpenTabInput,
    context: BrowserExtensionContext,
  ): Promise<TabSummary & { readonly existed: boolean }> {
    const { id } = input;
    const { threadId } = context;
    if (id === undefined) return await this.createTab(input, context);
    if (!threadId || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "A named tab needs a thread and a lowercase id like work-mail.",
      );
    }
    const key = JSON.stringify([threadId, id]);
    if (this.opening.has(key)) {
      throw new BrowserExtensionError("BrowserActionFailed", "This tab is already being opened.");
    }
    const matches = (tab: AgentTab) => !tab.lent && tab.id === id && tab.threadIds.has(threadId);
    const tab = [...this.tabs.values()].find(matches);
    if (tab) {
      tab.lastUsedAt = Date.now();
      if (input.profileId !== undefined && tab.profileId !== input.profileId)
        throw new BrowserExtensionError(
          "BrowserActionFailed",
          "This named tab belongs to a different profile.",
        );
      const link = this.link(tab.profileId);
      await this.ensureAttached(link, tab);
      const page = await currentPage(this.guardedCdp(link, tab, context.signal), tab.tabId).catch(
        (error: unknown) => {
          throw toBrowserActionError(error, tab.tabId);
        },
      );
      const result = await this.actionResult(link, tab, context, page);
      if (input.keepOpen !== undefined && input.keepOpen !== tab.keepOpen) {
        await link.call("tabs.keepOpen", { tabId: tab.tabId, keepOpen: input.keepOpen });
        tab.keepOpen = input.keepOpen;
      }
      this.threadProfiles.set(threadId, tab.profileId);
      return { ...result, id, existed: true };
    }
    // A reconnect can still restore the original tab. Never replace it in another profile.
    for (const pending of this.disconnected.values()) {
      if ([...pending.values()].some(matches)) {
        throw new BrowserExtensionError(
          "ExtensionNotConnected",
          "The named tab's browser is reconnecting.",
        );
      }
    }
    this.opening.add(key);
    try {
      return await this.createTab(input, context);
    } finally {
      this.opening.delete(key);
    }
  }

  /** Opens a tab the agent owns, in the agents' group, and attaches to it. */
  private async createTab(
    input: OpenTabInput,
    context: BrowserExtensionContext,
  ): Promise<TabSummary & { readonly existed: boolean }> {
    const selected = input.profileId ?? this.selectedProfile(context.threadId);
    // Include disconnected profiles. A reconnect race must never choose a different account.
    if (selected === undefined && this.relay.status().browsers.length > 1) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Several profiles are paired. Use synara_browser_status and open with the requested profileId.",
      );
    }
    const link = this.link(selected);
    const requested = input.url?.trim() ?? "";
    if (requested !== "") this.assertSite(requested);
    const group = input.group?.trim() || DEFAULT_GROUP;
    context.signal?.throwIfAborted();
    const created = await link.call<{ tabId?: number }>("tabs.create", {
      url: requested === "" ? "about:blank" : requested,
      group,
      agent: true,
      ...(input.keepOpen === true ? { keepOpen: true } : {}),
    });
    if (context.threadId && created?.tabId)
      this.threadProfiles.set(context.threadId, link.profileId);
    return await this.trackCreatedTab(input, context, link, created?.tabId, requested, group);
  }

  private async trackCreatedTab(
    input: OpenTabInput,
    context: BrowserExtensionContext,
    link: ExtensionLink,
    tabId: number | undefined,
    requested: string,
    group: string,
    popupOrigin?: string,
  ) {
    if (typeof tabId !== "number") {
      throw new BrowserExtensionError("BrowserActionFailed", "The browser opened no tab.");
    }
    if (this.tabs.has(tabId)) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "The browser reused a tracked tab ID.",
      );
    }
    try {
      await this.attach(link, tabId);
      if (popupOrigin) {
        const { url } = await this.assertCurrentTabSite(link, tabId);
        context.signal?.throwIfAborted();
        if (!url || new URL(url).origin !== popupOrigin) throw new Error("Popup site changed.");
      }
    } catch (error) {
      if (popupOrigin)
        await link.call("debugger.detach", { tabId, keep: false }).catch(() => undefined);
      else await link.call("tabs.remove", { tabId }).catch(() => undefined);
      if (error instanceof BrowserExtensionError) throw error;
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        `Could not attach to the new tab: ${describeError(error)}`,
        tabId,
      );
    }
    const now = Date.now();
    const tab: AgentTab = {
      id: input.id,
      tabId,
      profileId: link.profileId,
      group,
      keepOpen: input.keepOpen === true,
      openedAt: now,
      lastUsedAt: now,
      detached: false,
      paused: false,
      pendingHandoffId: null,
      url: requested === "" ? "about:blank" : requested,
      title: "",
      threadIds: new Set(context.threadId ? [context.threadId] : []),
      lent: false,
    };
    this.tabs.set(tabId, tab);
    this.ensureCleanup();
    if (context.threadId && link.profile.capabilities.has("tab-recovery")) {
      const token = this.relay.pairing.tokenFor(link.profileId);
      if (token) {
        try {
          const grant = this.recovery.issue(token, link.tabIds.toBrowser(link.profileId, tabId), {
            threadId: context.threadId,
            id: tab.id,
            group,
            openedAt: now,
          });
          await link.call("tabs.keepOpen", { tabId, keepOpen: tab.keepOpen, grant }, 3000);
        } catch {
          // Opening has already committed. The next desktop run will refuse
          // the orphan rather than retrying the open and creating a duplicate.
        }
      }
    }
    // The tab is opened at its URL but has not landed yet; callers act on the
    // document, so wait for it the way navigate does.
    const cdp = this.guardedCdp(link, tab, context.signal);
    const page = await waitForLoad(
      cdp,
      tabId,
      undefined,
      requested !== "" && requested !== "about:blank",
    ).catch(optionalPageResult);
    context.signal?.throwIfAborted();
    if (page) {
      this.assertSite(page.url, tabId);
      tab.url = page.url;
      tab.title = page.title;
    }
    return {
      tabId,
      url: tab.url,
      title: tab.title,
      group,
      profileId: tab.profileId,
      lent: false,
      ...(tab.id ? { id: tab.id } : {}),
      existed: false,
    };
  }

  list(context: BrowserExtensionContext): readonly TabSummary[] {
    return [...this.tabs.values()]
      .filter(
        (tab) =>
          (context.threadId === undefined || tab.lent || tab.threadIds.has(context.threadId)) &&
          (!tab.url || decideSite(this.settings, tab.url).allowed),
      )
      .map((tab) => ({
        id: tab.lent ? undefined : tab.id,
        tabId: tab.tabId,
        url: tab.url,
        title: tab.title,
        group: tab.group,
        profileId: tab.profileId,
        lent: tab.lent,
      }));
  }

  async read(
    input: {
      readonly tabId?: number | undefined;
      readonly textLimit?: number | undefined;
      readonly textOffset?: number | undefined;
      readonly elementOffset?: number | undefined;
      readonly elementLimit?: number | undefined;
      readonly waitFor?: PageCondition;
      readonly find?: string | undefined;
      readonly diff?: boolean | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<TabSummary & PageRead & { removedRefs?: string[]; textChanged?: boolean }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    await this.ensureAttached(link, tab);
    const actedAt = tab.actedAt;
    if (actedAt && !input.waitFor && Date.now() - actedAt < 1000) {
      // Pay the settle cost once on a follow-up read, never between clicks.
      await delay(Math.max(0, actedAt + 190 - Date.now()), undefined, { signal: context.signal });
      while (link.profile.capabilities.has("network-quiet") && Date.now() - actedAt < 1000) {
        this.assertPageAvailable(tab);
        context.signal?.throwIfAborted();
        if ((await link.call<{ quiet: boolean }>("network.quiet", { tabId: tab.tabId })).quiet)
          break;
        await delay(50, undefined, { signal: context.signal });
      }
    }
    if (tab.actedAt === actedAt) delete tab.actedAt;
    const page = await readPage(
      this.guardedCdp(link, tab, input.waitFor?.signal ?? context.signal),
      tab.tabId,
      input,
    ).catch((error: unknown) => {
      throw toBrowserActionError(error, tab.tabId);
    });
    this.assertPageAvailable(tab);
    this.assertSite(page.url, tab.tabId);
    this.touch(tab, context);
    tab.url = page.url;
    tab.title = page.title;
    const key = JSON.stringify([
      input.find,
      input.elementLimit,
      input.elementOffset,
      input.textLimit,
      input.textOffset,
    ]);
    const previous = tab.previous;
    tab.previous = { threadId: context.threadId, key, page };
    const delta =
      input.diff &&
      previous &&
      previous.threadId === context.threadId &&
      previous.key === key &&
      previous.page.url === page.url
        ? previous.page
        : undefined;
    const old = new Map(delta?.elements.map((item) => [item.ref, JSON.stringify(item)]));
    const current = new Set(page.elements.map((item) => item.ref));
    return {
      tabId: tab.tabId,
      url: page.url,
      title: page.title,
      group: tab.group,
      profileId: tab.profileId,
      lent: tab.lent,
      ...(delta
        ? {
            removedRefs: [...old.keys()].filter((ref) => !current.has(ref)),
            textChanged: page.text !== delta.text,
          }
        : {}),
      text: delta?.text === page.text ? "" : page.text,
      textTruncated: page.textTruncated,
      elements: delta
        ? page.elements.filter((item) => old.get(item.ref) !== JSON.stringify(item))
        : page.elements,
      elementsTruncated: page.elementsTruncated,
    };
  }

  /**
   * What the tab's last requests did, so an agent can see the request that failed
   * instead of inferring it from a blank page. The relay keeps the bounded,
   * redacted summary; the agent never receives headers, bodies or cookies.
   */
  async network(
    input: {
      readonly tabId?: number | undefined;
      readonly limit?: number | undefined;
      readonly failedOnly?: boolean | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<TabSummary & { readonly requests: readonly NetworkRequest[] }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    this.assertPageAvailable(tab);
    await this.assertCurrentTabSite(link, tab.tabId);
    this.assertPageAvailable(tab);
    context.signal?.throwIfAborted();
    const answer = await link
      .call<{ requests?: readonly NetworkRequest[] }>("network.list", {
        tabId: tab.tabId,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.failedOnly === true ? { failedOnly: true } : {}),
      })
      .catch((error: unknown) => {
        throw toBrowserActionError(error, tab.tabId);
      });
    this.assertPageAvailable(tab);
    this.touch(tab, context);
    return {
      tabId: tab.tabId,
      url: tab.url,
      title: tab.title,
      group: tab.group,
      profileId: tab.profileId,
      lent: tab.lent,
      requests: (answer.requests ?? []).filter(
        (request) => decideSite(this.settings, request.url).allowed,
      ),
    };
  }

  async navigate(
    input:
      | { readonly tabId: number; readonly url: string }
      | { readonly tabId: number; readonly action: "back" | "forward" | "reload" },
    context: BrowserExtensionContext,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    if ("url" in input) this.assertSite(input.url, tab.tabId);
    await this.ensureAttached(link, tab);
    try {
      return await this.withDownloads(tab, async () => {
        const cdp = this.guardedCdp(link, tab, signal ?? context.signal);
        const page =
          "url" in input
            ? await navigate(cdp, tab.tabId, input.url)
            : await this.navigateHistory(cdp, tab.tabId, input.action);
        return await this.actionResult(link, tab, context, page, signal);
      });
    } catch (error) {
      throw toBrowserActionError(error, tab.tabId);
    }
  }

  private async navigateHistory(
    cdp: CdpLink,
    tabId: number,
    action: "back" | "forward" | "reload",
  ) {
    const deadline = Date.now() + 30_000;
    let committed: () => Promise<boolean>;
    if (action === "reload") {
      const loader = async () => {
        const { frameTree } = await cdp.sendCdp<{ frameTree: { frame: { loaderId: string } } }>(
          tabId,
          "Page.getFrameTree",
        );
        return frameTree.frame.loaderId;
      };
      const loaderId = await loader();
      await cdp.sendCdp(tabId, "Page.reload", { loaderId });
      committed = async () => (await loader()) !== loaderId;
    } else {
      const history = () =>
        cdp.sendCdp<{
          currentIndex: number;
          entries: { id: number; url: string }[];
        }>(tabId, "Page.getNavigationHistory");
      const { entries, currentIndex } = await history();
      const target = entries[currentIndex + (action === "back" ? -1 : 1)];
      if (!target)
        throw new BrowserExtensionError(
          "BrowserActionFailed",
          `No page to go ${action} to.`,
          tabId,
        );
      // Target the exact entry we checked, even if the page changes its history.
      this.assertSite(target.url, tabId);
      await cdp.sendCdp(tabId, "Page.navigateToHistoryEntry", { entryId: target.id });
      committed = async () => {
        const next = await history();
        return next.entries[next.currentIndex]?.id === target.id;
      };
    }
    // Chrome can acknowledge the command while the old document still reports "complete".
    // During a renderer swap Chrome can briefly have no active page. Poll only
    // the read. Replaying the navigation itself could skip a history entry.
    const hasCommitted = () =>
      committed().catch((error: unknown) => {
        if (
          error instanceof ExtensionRpcError &&
          error.message.includes("Not attached to an active page")
        )
          return false;
        throw error;
      });
    while (!(await hasCommitted())) {
      if (Date.now() >= deadline)
        throw new Error("Navigation did not finish. Read the tab before trying again.");
      await delay(100);
    }
    return await waitForLoad(cdp, tabId, deadline - Date.now());
  }

  // Chrome can omit openerTabId. Observe a window request only on the approved source tab.
  private async observePopup<T>(
    link: ExtensionLink,
    tab: AgentTab,
    context: BrowserExtensionContext,
    act: (cdp: CdpLink) => Promise<T>,
  ) {
    const cdp = this.guardedCdp(link, tab, context.signal);
    let popupRequested = false;
    const unsubscribe = link.subscribe((_, event) => {
      if (
        event.method === "debugger.event" &&
        event.params.tabId === tab.tabId &&
        event.params.method === "Page.windowOpen"
      )
        popupRequested = true;
    });
    try {
      const result = await act(cdp);
      return { ...result, popupRequested };
    } finally {
      unsubscribe();
    }
  }

  private async actionResult(
    link: ExtensionLink,
    tab: AgentTab,
    context: BrowserExtensionContext,
    page: {
      readonly url: string;
      readonly title: string;
      readonly readyState?: string;
      readonly popupRequested?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    const { tabId } = tab;
    const popupRequested = page.popupRequested;
    let location = await this.assertCurrentTabSite(link, tabId);
    // A click or submit can start loading before Chrome replaces the old document.
    if (location.pendingUrl || location.url !== page.url || page.readyState === "loading") {
      const deadline = Date.now() + 10_000;
      while (location.pendingUrl && Date.now() < deadline) {
        await delay(100, undefined, { signal: signal ?? context.signal });
        location = await this.assertCurrentTabSite(link, tabId);
      }
      const cdp = this.guardedCdp(link, tab, signal ?? context.signal);
      page = await waitForLoad(cdp, tabId, deadline - Date.now());
    }
    this.assertSite(page.url, tabId);
    if (this.tabs.get(tabId) !== tab || tab.paused) {
      throw new BrowserExtensionError(
        "TabNotOwned",
        "The tab is no longer available to the agent.",
        tabId,
      );
    }
    const urlChanged = tab.url !== page.url;
    this.touch(tab, context);
    tab.url = page.url;
    tab.title = page.title;
    return {
      tabId,
      ...(location.hasUnownedPopup || popupRequested
        ? {
            popup: {
              owned: false as const,
              note: "For a same-site popup use synara_browser_popup. Otherwise ask the person to lend it from the toolbar.",
            },
          }
        : {}),
      url: page.url,
      title: page.title,
      group: tab.group,
      profileId: tab.profileId,
      lent: tab.lent,
      urlChanged,
      loading: Boolean(location.pendingUrl || (page.readyState && page.readyState !== "complete")),
    };
  }

  async act(
    tabId: number,
    ref: string,
    action: ElementAction,
    context: BrowserExtensionContext,
    signal: AbortSignal,
  ): Promise<ActionResult> {
    const tab = this.ownedTab(tabId, context);
    const link = this.link(tab.profileId);
    signal.throwIfAborted();
    await this.ensureAttached(link, tab);
    const cdp = this.guardedCdp(link, tab, signal);
    // A cancelled gesture must still release a pressed key or button on the same owned tab.
    const release = this.guardedCdp(link, tab);
    try {
      return await this.withDownloads(tab, async () => {
        await actOnElement(cdp, release, tabId, ref, action);
        if (action.kind === "press" || action.kind === "select") tab.actedAt = Date.now();
        return await this.actionResult(link, tab, context, await currentPage(cdp, tabId), signal);
      });
    } catch (error) {
      throw toBrowserActionError(error, tabId);
    }
  }

  async click(
    input: {
      readonly tabId?: number | undefined;
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly text?: string | undefined;
      readonly x?: number | undefined;
      readonly y?: number | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<ActionResult> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    const point = input.x !== undefined || input.y !== undefined;
    if (
      [input.ref, input.selector, input.text, point || undefined].filter(Boolean).length !== 1 ||
      (point &&
        (!(Number.isSafeInteger(input.x) && Number.isSafeInteger(input.y)) ||
          Number(input.x) < 0 ||
          Number(input.y) < 0))
    ) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Name the element to click.",
        tab.tabId,
      );
    }
    await this.ensureAttached(link, tab);
    try {
      return await this.withDownloads(tab, async () => {
        const page = await this.observePopup(link, tab, context, (cdp) =>
          clickElement(
            cdp,
            tab.tabId,
            {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              x: input.x,
              y: input.y,
            },
            this.guardedCdp(link, tab),
            context.signal,
          ),
        );
        tab.actedAt = Date.now();
        return await this.actionResult(link, tab, context, page);
      });
    } catch (error) {
      throw toBrowserActionError(error, tab.tabId);
    }
  }

  async type(
    input: {
      readonly tabId?: number | undefined;
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly text: string;
      readonly clear?: boolean | undefined;
      readonly submit?: boolean | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<ActionResult & { readonly value: string }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    if (input.ref === undefined && input.selector === undefined) {
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Name the field to type into.",
        tab.tabId,
      );
    }
    await this.ensureAttached(link, tab);
    const type = (cdp: CdpLink) =>
      typeInto(
        cdp,
        tab.tabId,
        { ref: input.ref, selector: input.selector },
        input.text,
        {
          clear: input.clear,
          submit: input.submit,
        },
        this.guardedCdp(link, tab),
      );
    try {
      return await this.withDownloads(tab, async () => {
        const page = await (input.submit
          ? this.observePopup(link, tab, context, type)
          : type(this.guardedCdp(link, tab, context.signal)));
        if (input.submit) tab.actedAt = Date.now();
        return { ...(await this.actionResult(link, tab, context, page)), value: page.value };
      });
    } catch (error) {
      throw toBrowserActionError(error, tab.tabId);
    }
  }

  async screenshot(
    input: ScreenshotOptions & {
      labels?: boolean | undefined;
      readonly tabId?: number | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<TabSummary & { readonly data: string }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    await this.ensureAttached(link, tab);
    const cdp = this.guardedCdp(link, tab, context.signal);
    const shot = await (
      input.labels ? labelViewport(cdp, tab.tabId) : captureScreenshot(cdp, tab.tabId, input)
    ).catch((error: unknown) => {
      throw toBrowserActionError(error, tab.tabId);
    });
    this.touch(tab, context);
    const page = await currentPage(cdp, tab.tabId).catch(optionalPageResult);
    this.assertPageAvailable(tab);
    context.signal?.throwIfAborted();
    if (page) {
      this.assertSite(page.url, tab.tabId);
      tab.url = page.url;
      tab.title = page.title;
    }
    return {
      tabId: tab.tabId,
      url: tab.url,
      title: tab.title,
      group: tab.group,
      profileId: tab.profileId,
      lent: tab.lent,
      data: shot.data,
      ...("labels" in shot ? { labels: shot.labels } : {}),
    };
  }

  private async handoffAddress(link: ExtensionLink, tabId: number): Promise<string> {
    const { url } = await this.assertCurrentTabSite(link, tabId);
    if (!url || url === "about:blank")
      throw new BrowserExtensionError(
        "BrowserActionFailed",
        "Navigate to a web page before requesting a handoff.",
        tabId,
      );
    return url;
  }

  private async showHandoff(link: ExtensionLink, handoffId: string): Promise<void> {
    const pending = this.handoffs.get(handoffId);
    if (!pending) return;
    const { tab, message } = pending;
    const url = await this.handoffAddress(link, tab.tabId);
    if (
      this.handoffs.get(handoffId) !== pending ||
      this.tabs.get(tab.tabId) !== tab ||
      this.relay.link(tab.profileId) !== link
    )
      return;
    await link.call("pageStatus.set", {
      tabId: tab.tabId,
      state: "waiting",
      handoffId,
      message,
      url,
    });
  }

  /**
   * Hands the tab to the person: the debugger detaches so their own typing works,
   * an in-page card explains what is needed, and the call returns when they press
   * Continue. The agent gets the page back on resume.
   */
  async handoff(
    input: {
      readonly tabId?: number | undefined;
      readonly message?: string | undefined;
      readonly timeoutMs?: number | undefined;
      readonly wait?: boolean | undefined;
    },
    context: BrowserExtensionContext,
  ): Promise<
    TabSummary & {
      readonly handoffId: string;
      readonly resumed: boolean;
      readonly timedOut: boolean;
      readonly closed: boolean;
      readonly stopped: HandoffStop | "pending";
      readonly note?: string;
    }
  > {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    await this.handoffAddress(link, tab.tabId);
    context.signal?.throwIfAborted();
    if (this.tabs.get(tab.tabId) !== tab || this.relay.link(tab.profileId) !== link)
      throw new BrowserExtensionError("TabNotOwned", "The tab was released.", tab.tabId);
    if (tab.pendingHandoffId !== null) {
      throw new BrowserExtensionError(
        "HandoffRequired",
        "This tab already has a pending handoff.",
        tab.tabId,
      );
    }
    this.handoffCounter += 1;
    const handoffId = `handoff-${this.handoffCounter}-${tab.tabId}`;
    tab.pendingHandoffId = handoffId;
    tab.paused = true;
    const message =
      input.message?.trim() ||
      "Finish signing in here. Synara will pick up again when you press Continue.";
    // Registered before the card is drawn: a person can press Continue the instant
    // it appears, and that must resolve this handoff rather than be dropped.
    const pending = this.waitForHandoff(
      handoffId,
      tab,
      input.timeoutMs ?? HANDOFF_DEFAULT_TIMEOUT_MS,
      message.slice(0, 300),
      input.wait === false ? undefined : context.signal,
    );
    try {
      await link.call("debugger.detach", { tabId: tab.tabId, keep: true });
      tab.detached = true;
      await this.showHandoff(link, handoffId);
    } catch (error) {
      this.finishHandoff(handoffId, "closed");
      tab.pendingHandoffId = null;
      throw toBrowserActionError(error, tab.tabId);
    }
    this.touch(tab, context);
    const summary = {
      tabId: tab.tabId,
      url: tab.url,
      title: tab.title,
      group: tab.group,
      profileId: tab.profileId,
      lent: tab.lent,
      handoffId,
    };
    const settled = pending.then(async (stop) => {
      if (stop === "timeout" || stop === "disconnected" || stop === "cancelled") {
        await this.assertCurrentTabSite(link, tab.tabId)
          .then(({ url }) => {
            if (!url || this.tabs.get(tab.tabId) !== tab || tab.pendingHandoffId !== handoffId)
              return;
            return link.call("pageStatus.set", {
              tabId: tab.tabId,
              url,
              state: stop === "cancelled" ? "cancelled" : "expired",
              handoffId,
            });
          })
          .catch(() => undefined);
      }
      tab.paused = stop !== "continue";
      tab.pendingHandoffId = null;
      return {
        ...summary,
        resumed: stop === "continue",
        timedOut: stop === "timeout",
        closed: stop === "closed",
        stopped: stop,
        ...(stop === "continue"
          ? { note: "The tab is still yours: call synara_browser_read to see what the person did." }
          : {}),
      };
    });
    if (input.wait === false) {
      return {
        ...summary,
        resumed: false,
        timedOut: false,
        closed: false,
        stopped: "pending" as const,
      };
    }
    return await settled;
  }

  private waitForHandoff(
    handoffId: string,
    tab: AgentTab,
    timeoutMs: number,
    message: string,
    signal?: AbortSignal,
  ): Promise<HandoffStop> {
    return new Promise<HandoffStop>((resolve) => {
      const timer = setTimeout(
        () => this.finishHandoff(handoffId, "timeout"),
        Math.max(1_000, Math.min(timeoutMs, 30 * 60_000)),
      );
      timer.unref?.();
      const abort = () => this.finishHandoff(handoffId, "cancelled");
      this.handoffs.set(handoffId, {
        tab,
        timer,
        message,
        settle: (stop) => {
          signal?.removeEventListener("abort", abort);
          resolve(stop);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  private finishHandoff(handoffId: string, stop: HandoffStop): void {
    const handoff = this.handoffs.get(handoffId);
    if (!handoff) return;
    this.handoffs.delete(handoffId);
    clearTimeout(handoff.timer);
    handoff.settle(stop);
  }

  /** A close ends any handoff waiting on that tab, so its caller is not held for minutes. */
  private endHandoffsFor(tabId: number, stop: HandoffStop): void {
    for (const [id, handoff] of this.handoffs) {
      if (handoff.tab.tabId === tabId) this.finishHandoff(id, stop);
    }
  }

  async closeGroup(tabs: readonly TabSummary[], context: BrowserExtensionContext) {
    const closed: number[] = [];
    const skipped: number[] = [];
    for (const { tabId, profileId, group } of tabs) {
      const current = this.tabs.get(tabId);
      if (
        !current ||
        current.paused ||
        current.lent ||
        current.profileId !== profileId ||
        current.group !== group
      ) {
        skipped.push(tabId);
        continue;
      }
      await this.close({ tabId }, context);
      closed.push(tabId);
    }
    return { closed, skipped };
  }

  async advanced(
    tabId: number,
    name: string,
    args: Record<string, unknown>,
    context: BrowserExtensionContext,
  ) {
    const tab = this.ownedTab(tabId, context);
    const link = this.link(tab.profileId);
    await this.ensureAttached(link, tab);
    try {
      if (name === "synara_browser_dialog") {
        if (typeof args.accept !== "boolean") throw new Error("Choose accept or dismiss.");
        await this.guardedCdp(link, tab, context.signal).sendCdp(
          tabId,
          "Page.handleJavaScriptDialog",
          {
            accept: args.accept,
            ...(typeof args.promptText === "string" ? { promptText: args.promptText } : {}),
          },
        );
        return { tabId, accepted: args.accept };
      }
      if (name === "synara_browser_screenshot_diff") {
        const shot = await this.screenshot({ tabId }, context);
        const baseline = tab.baseline;
        if (
          !baseline ||
          baseline.threadId !== context.threadId ||
          baseline.url !== shot.url ||
          args.reset === true
        ) {
          if (shot.data.length > 8 * 1024 * 1024) throw new Error("Use a smaller viewport.");
          tab.baseline = { threadId: context.threadId, url: shot.url, data: shot.data };
          return { ...shot, baseline: true };
        }
        const diff = await compareScreenshots(baseline.data, shot.data);
        this.assertPageAvailable(tab);
        return { ...shot, ...diff, baseline: false };
      }
      const capability = permissionByTool.get(name);
      const token = this.relay.pairing.tokenFor(tab.profileId);
      if (!capability || !token || !this.permissions)
        throw new Error("This tool requires browser consent.");
      const { url } = await this.assertCurrentTabSite(link, tabId);
      if (!url) throw new Error("Wait for the page to load.");
      const origin = new URL(url).origin;
      const verify = async () => {
        const location = await this.assertCurrentTabSite(link, tabId);
        this.assertPageAvailable(tab);
        if (
          this.tabs.get(tabId) !== tab ||
          tab.detached ||
          this.relay.link(tab.profileId) !== link ||
          !location.url ||
          new URL(location.url).origin !== origin ||
          (location.pendingUrl && location.pendingUrl !== location.url)
        )
          throw new Error("Tab or site changed during the request.");
      };
      const profile =
        this.relay.status().browsers.find((item) => item.profileId === tab.profileId)?.name ??
        tab.profileId;
      await verify();
      const signal = await this.permissions.authorize({
        capability,
        origin,
        profile: profile.replace(/[\r\n]/g, " "),
        profileId: tab.profileId,
        token,
        signal: context.signal,
        verify,
      });
      if (capability === "popup") {
        if (tab.lent) throw new Error("Use the toolbar for popups of lent tabs.");
        const popup = await link.call<{ tabId?: number }>("tabs.adopt", { tabId, origin });
        return await this.trackCreatedTab(
          {},
          { ...context, signal },
          link,
          popup.tabId,
          "",
          tab.group,
          origin,
        );
      }
      const cdp = this.guardedCdp(link, tab, signal, origin);
      const result = await performAdvanced({
        cdp,
        link,
        tabId,
        origin,
        args,
        capability,
        workspaceRoot: context.workspaceRoot,
        signal,
        verify,
      });
      signal.throwIfAborted();
      await verify();
      return result;
    } catch (error) {
      throw toBrowserActionError(error, tabId);
    }
  }

  async close(
    input: { readonly tabId?: number | undefined },
    context: BrowserExtensionContext,
  ): Promise<{ readonly tabId: number; readonly closed: boolean; readonly released?: boolean }> {
    const tab = this.ownedTab(input.tabId, context);
    const link = this.link(tab.profileId);
    context.signal?.throwIfAborted();
    const handoffId = tab.pendingHandoffId;
    if (handoffId) {
      this.endHandoffsFor(tab.tabId, "closed");
      await this.assertCurrentTabSite(link, tab.tabId)
        .then(({ url }) => {
          if (!url || this.tabs.get(tab.tabId) !== tab) return;
          return link.call("pageStatus.set", {
            tabId: tab.tabId,
            state: "cancelled",
            handoffId,
            url,
          });
        })
        .catch(() => undefined);
    }
    context.signal?.throwIfAborted();
    if (this.tabs.get(tab.tabId) !== tab || this.relay.link(tab.profileId) !== link)
      throw new BrowserExtensionError("TabNotOwned", "The tab was released.", tab.tabId);
    try {
      if (tab.lent) await link.call("debugger.detach", { tabId: tab.tabId, keep: false });
      else await link.call("tabs.remove", { tabId: tab.tabId });
    } catch (error) {
      throw toBrowserActionError(error, tab.tabId);
    }
    this.downloads.forget(tab.tabId);
    if (this.tabs.get(tab.tabId) === tab) this.tabs.delete(tab.tabId);
    return tab.lent
      ? { tabId: tab.tabId, closed: false, released: true }
      : { tabId: tab.tabId, closed: true };
  }
}
