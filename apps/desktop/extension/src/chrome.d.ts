// FILE: extension/src/chrome.d.ts
// Purpose: The slice of the extension platform API the Synara Browser worker uses.
//          Declared as one interface rather than a `chrome.debugger` namespace,
//          because `debugger` is a reserved word in a namespace declaration. Kept
//          here instead of pulling @types/chrome into the monorepo.
// Layer: Synara Browser extension

declare interface ChromeEvent<Listener> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
}

declare interface ChromeStorageArea {
  get(keys?: string | readonly string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

declare interface ChromeTab {
  id?: number;
  openerTabId?: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  windowId?: number;
  groupId?: number;
  active?: boolean;
  status?: string;
}

declare interface ChromeDebuggee {
  tabId?: number;
  extensionId?: string;
}

declare interface ChromeDebuggeeSession {
  tabId?: number;
  sessionId?: string;
}

declare interface ChromeInjectionResult<T> {
  frameId: number;
  result?: T;
}

declare interface ChromeApi {
  readonly storage: {
    readonly local: ChromeStorageArea;
    readonly session: ChromeStorageArea;
    readonly onChanged: ChromeEvent<
      (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
    >;
  };
  readonly runtime: {
    readonly id: string;
    readonly lastError: { message?: string } | undefined;
    getURL(path: string): string;
    getManifest(): { version: string };
    getPlatformInfo(): Promise<{ os: string; arch: string }>;
    sendMessage(message: unknown): Promise<unknown>;
    openOptionsPage(): Promise<void>;
    readonly onStartup: ChromeEvent<() => void>;
    readonly onInstalled: ChromeEvent<(details: { reason: string }) => void>;
    readonly onMessage: ChromeEvent<
      (
        message: unknown,
        sender: { tab?: ChromeTab; frameId?: number },
        respond: (value?: unknown) => void,
      ) => boolean | undefined
    >;
  };
  readonly tabs: {
    create(properties: { url?: string; active?: boolean; windowId?: number }): Promise<ChromeTab>;
    get(tabId: number): Promise<ChromeTab>;
    query(info: {
      active?: boolean;
      currentWindow?: boolean;
      windowId?: number;
    }): Promise<ChromeTab[]>;
    remove(tabIds: number | readonly number[]): Promise<void>;
    ungroup(tabIds: number | readonly number[]): Promise<void>;
    group(options: {
      tabIds: number | readonly number[];
      createProperties?: { windowId?: number };
      groupId?: number;
    }): Promise<number>;
    readonly onCreated: ChromeEvent<(tab: ChromeTab) => void>;
    readonly onRemoved: ChromeEvent<
      (tabId: number, info: { windowId: number; isWindowClosing: boolean }) => void
    >;
    readonly onUpdated: ChromeEvent<
      (tabId: number, change: { url?: string; status?: string }) => void
    >;
    readonly onActivated: ChromeEvent<(info: { tabId: number; windowId: number }) => void>;
  };
  readonly tabGroups: {
    get(groupId: number): Promise<{ id: number; title?: string; color: string }>;
    update(
      groupId: number,
      properties: { title?: string; color?: string; collapsed?: boolean },
    ): Promise<{ id: number; title?: string; color: string }>;
    readonly onRemoved: ChromeEvent<(group: { id: number; title?: string; color: string }) => void>;
  };
  readonly webNavigation: {
    readonly onCreatedNavigationTarget: ChromeEvent<
      (event: { sourceTabId: number; sourceFrameId: number; tabId: number }) => void
    >;
  };
  readonly debugger: {
    attach(target: ChromeDebuggee, requiredVersion: string): Promise<void>;
    detach(target: ChromeDebuggee): Promise<void>;
    sendCommand(target: ChromeDebuggee, method: string, commandParams?: object): Promise<object>;
    readonly onEvent: ChromeEvent<
      (source: ChromeDebuggeeSession, method: string, params?: object) => void
    >;
    readonly onDetach: ChromeEvent<(source: ChromeDebuggeeSession, reason: string) => void>;
  };
  readonly scripting: {
    executeScript<T>(details: {
      target: { tabId: number; allFrames?: boolean };
      func: (...args: never[]) => T;
      args?: readonly unknown[];
    }): Promise<Array<ChromeInjectionResult<T>>>;
  };
  readonly action: {
    setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
    setTitle(details: { title: string }): Promise<void>;
    readonly onClicked: ChromeEvent<(tab: ChromeTab) => void>;
  };
  readonly alarms: {
    create(name: string, info: { periodInMinutes?: number; delayInMinutes?: number }): void;
    clear(name: string): Promise<boolean>;
    readonly onAlarm: ChromeEvent<(alarm: { name: string }) => void>;
  };
}

declare const chrome: ChromeApi;
