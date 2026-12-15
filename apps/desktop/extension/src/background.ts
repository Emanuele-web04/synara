import { showHandoffCard, hideHandoffCard } from "./handoff.js";
// FILE: extension/src/background.ts
// Purpose: The Synara Browser service worker: keeps one authenticated socket to the
//          desktop relay, answers its commands against the user's real tabs, lends a
//          tab from the toolbar, and hands a tab over with an in-page Continue card.
// Layer: Synara Browser extension

import {
  DEFAULT_PORT,
  EXTENSION_PATH,
  isJsonObject,
  numberParam,
  parseMessage,
  PROTOCOL_VERSION,
  stringParam,
  type JsonObject,
} from "./protocol";
import { NetworkLog } from "./network";
import { consoleText, observeClicks } from "./observe";
import {
  ecdhKeyPair,
  normalizePairingCode,
  pairingCodeMaterial,
  pairingProof,
  pairingSessionKey,
  randomNonce,
  sameSecret,
  sessionProof,
  unwrapToken,
  type EcdhKeyPair,
  type HandshakeTranscript,
} from "./pairing";

const PROFILE_KEY = "synara.profile";
const TOKEN_KEY = "synara.token";
const PAIRING_CODE_KEY = "synara.pairingCode";
const PAIRING_ERROR_KEY = "synara.pairingError";
const PORT_KEY = "synara.port";
const TABS_KEY = "synara.attachedTabs";
const CONNECT_TIMEOUT_MS = 8_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 20_000;
const ALARM_NAME = "synara.connect";

interface ProfileRecord {
  readonly id: string;
  readonly name?: string;
}

interface Handshake {
  readonly nonce: string;
  readonly port: number;
  readonly token?: string;
  readonly code?: string;
  readonly ecdh?: EcdhKeyPair;
  session?: { readonly key: Uint8Array; readonly relayNonce: string };
}

let socket: WebSocket | undefined;
let connectionAttempt = 0;
let trusted = false;
/** This worker proved itself on the open socket and is waiting for the relay's welcome. */
let confirming = false;
let handshake: Handshake | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = RETRY_MIN_MS;
// Chrome can wake the worker for startup, installation and alarms concurrently.
// Serialize only connection and credential transitions, never browser commands.
let transitions = Promise.resolve();
function transition(task: () => Promise<void>): void {
  transitions = transitions.then(task).catch((error: unknown) => {
    console.warn("Synara Browser connection failed:", text(error));
  });
}
const grants = new Map<number, string>();
const agentTabs = new Set<number>();
interface Observation {
  id: string;
  origin: string;
  demo: boolean;
  timer: ReturnType<typeof setTimeout>;
  started: number;
  messages: string[];
  frameId?: string;
  contextId?: number;
}
const observations = new Map<number, Observation>();
async function stopObservation(tabId: number, id?: string) {
  const entry = observations.get(tabId);
  if (!entry || (id && entry.id !== id)) return;
  clearTimeout(entry.timer);
  observations.delete(tabId);
  if (entry.demo)
    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: observeClicks,
        args: ["stop", entry.id, entry.origin, 0],
      })
      .catch(() => undefined);
  else await chrome.debugger.sendCommand({ tabId }, "Runtime.disable").catch(() => undefined);
}

// onCreated can attribute a new tab to the active tab instead of its
// background opener. Use only the browser's navigation-source relationship.
const popupOpeners = new Map<number, { opener: number; created: number }>();
/** Agent-controlled tabs the person lent from the toolbar rather than an agent opening. */
const lentTabs = new Set<number>();
const keepOpenTabs = new Set<number>();
/** Attached tabs a handoff released: still the agent's, just not being driven right now. */
const handedOffTabs = new Set<number>();
const handoffCards = new Map<number, string>();
const network = new NetworkLog();

function text(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

async function stored<T>(key: string): Promise<T | undefined> {
  const value = (await chrome.storage.local.get(key))[key];
  return value as T | undefined;
}

async function profile(): Promise<ProfileRecord> {
  const existing = await stored<ProfileRecord>(PROFILE_KEY);
  if (existing?.id) return existing;
  const created: ProfileRecord = { id: crypto.randomUUID(), name: browserName() };
  await chrome.storage.local.set({ [PROFILE_KEY]: created });
  return created;
}

function validRelayPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

async function relayPort(): Promise<number> {
  const configured = await stored<number>(PORT_KEY);
  return validRelayPort(configured) ? configured : DEFAULT_PORT;
}

function send(message: JsonObject): void {
  if (!socket || socket.readyState !== WebSocket.OPEN || !trusted) return;
  socket.send(JSON.stringify(message));
}

async function setBadge(connected: boolean): Promise<void> {
  await chrome.action.setBadgeText({ text: connected ? "on" : "" }).catch(() => undefined);
  await chrome.action
    .setBadgeBackgroundColor({ color: connected ? "#2f9e44" : "#868e96" })
    .catch(() => undefined);
}

async function credential(): Promise<{ token?: string; code?: string } | undefined> {
  const token = await stored<string>(TOKEN_KEY);
  if (typeof token === "string" && token.length > 0) return { token };
  const code = normalizePairingCode(await stored<string>(PAIRING_CODE_KEY));
  return code === undefined ? undefined : { code };
}

async function hello(current: WebSocket): Promise<void> {
  const using = await credential();
  if (!using) {
    // Nothing to prove yet: wait for a code from the options page.
    return;
  }
  if (socket !== current || current.readyState !== WebSocket.OPEN) return;
  const record = await profile();
  const port = Number(new URL(current.url).port);
  const nonce = randomNonce();
  const ecdh = using.code ? await ecdhKeyPair() : undefined;
  handshake = {
    nonce,
    port,
    ...(using.token ? { token: using.token } : {}),
    ...(using.code ? { code: using.code } : {}),
    ...(ecdh ? { ecdh } : {}),
  };
  setTimeout(() => {
    if (socket === current && current.readyState === WebSocket.OPEN && !trusted) {
      current.close(4006, "Relay did not pair");
    }
  }, CONNECT_TIMEOUT_MS);
  current.send(
    JSON.stringify({
      method: "hello",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        version: chrome.runtime.getManifest().version,
        profileId: record.id,
        profileName:
          (record.name === "Chrome" || !record.name ? browserName() : record.name) +
          " · " +
          record.id.slice(-6),
        browser: browserName(),
        capabilities: [
          "tab-release",
          "tab-windows",
          "keep-open",
          "tab-pages",
          "tab-inventory",
          "tab-recovery",
          "read-page",
          "network-quiet",
          "observe",
          "chooser",
        ],
        pairing: {
          nonce,
          mode: using.token ? "token" : "code",
          ...(ecdh ? { ecdh: ecdh.publicKey } : {}),
        },
      },
    }),
  );
}

function browserName(): string {
  const agent = navigator.userAgent;
  if (/Edg\//.test(agent)) return "Edge";
  if (/OPR\//.test(agent)) return "Opera";
  if (/Brave/.test(agent)) return "Brave";
  return "Chrome";
}

async function verify(current: WebSocket, data: string): Promise<void> {
  const pending = handshake;
  if (!pending) return;
  const message = parseMessage(data);
  const params = isJsonObject(message?.params) ? message.params : {};
  const refuse = (reason: string) => {
    handshake = undefined;
    if (socket === current && current.readyState === WebSocket.OPEN)
      current.close(4006, `Relay failed pairing: ${reason}`);
  };

  if (pending.session) {
    if (
      message?.method !== "auth.token" ||
      !sameSecret(await sessionProof(pending.session.key, "relay"), params.proof)
    ) {
      return refuse("wrong code proof");
    }
    const token = await unwrapToken(pending.session.key, params.wrapped);
    if (!token) return refuse("no token");
    await chrome.storage.local.set({ [TOKEN_KEY]: token });
    await chrome.storage.local.remove(PAIRING_CODE_KEY);
    await finishPairing(current, token, pending, pending.session.relayNonce);
    return;
  }

  if (message?.method !== "auth.challenge" || typeof params.nonce !== "string") {
    return refuse("unexpected message");
  }
  const relayNonce = params.nonce;
  if (pending.token) {
    if (
      !sameSecret(
        await pairingProof(pending.token, "relay", pending.port, relayNonce, pending.nonce),
        params.proof,
      )
    ) {
      return refuse("wrong proof");
    }
    await finishPairing(current, pending.token, pending, relayNonce);
    return;
  }
  if (!pending.code || !pending.ecdh) return refuse("nothing to prove");
  const secret = await pending.ecdh.secret(params.ecdh);
  if (!secret) return refuse("no key exchange");
  const transcript: HandshakeTranscript = {
    port: pending.port,
    extensionNonce: pending.nonce,
    relayNonce,
    extensionKey: pending.ecdh.publicKey,
    relayKey: String(params.ecdh),
  };
  const key = await pairingSessionKey(await pairingCodeMaterial(pending.code), secret, transcript);
  pending.session = { key, relayNonce };
  current.send(
    JSON.stringify({
      method: "auth.code",
      params: { proof: await sessionProof(key, "extension") },
    }),
  );
}

async function finishPairing(
  current: WebSocket,
  token: string,
  pending: Handshake,
  relayNonce: string,
): Promise<void> {
  handshake = undefined;
  if (socket !== current || current.readyState !== WebSocket.OPEN) return;
  current.send(
    JSON.stringify({
      method: "auth.response",
      params: {
        proof: await pairingProof(token, "extension", pending.port, pending.nonce, relayNonce),
      },
    }),
  );
  retryDelay = RETRY_MIN_MS;
  // `trusted` waits for the relay's `welcome`: a socket that dies between the
  // proof and the confirmation never counts as connected.
  confirming = true;
}

async function onWelcome(current: WebSocket): Promise<void> {
  connectionAttempt = 0;
  trusted = true;
  await announceTabs(current);
  if (socket !== current || !trusted) return;
  send({ method: "ready" });
  await chrome.storage.local.set({ [PORT_KEY]: Number(new URL(current.url).port) });
  await chrome.storage.local.remove(PAIRING_ERROR_KEY);
  if (socket === current) await setBadge(true);
}

async function announceTabs(current: WebSocket) {
  await Promise.all(
    [...agentTabs].map(async (tabId) => {
      // A disconnected handoff must not silently lend the person's tab again.
      if (handedOffTabs.has(tabId) && lentTabs.has(tabId)) {
        forgetTab(tabId);
        return;
      }
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab || socket !== current || !trusted || !agentTabs.has(tabId)) return;
      const grant =
        !handedOffTabs.has(tabId) && !lentTabs.has(tabId) ? grants.get(tabId) : undefined;
      send({
        method: "debugger.attached",
        params: {
          tabId,
          agent: !lentTabs.has(tabId),
          ...(grant ? { grant, url: tab.url ?? "", keepOpen: keepOpenTabs.has(tabId) } : {}),
        },
      });
    }),
  );
}

// Session storage ends with this browser session. A saved id alone never grants
// access: only adopt a debugger that is still attached by this extension.
function saveTabs(): void {
  transition(async () => {
    const tabs = [...agentTabs]
      .filter((tabId) => !handedOffTabs.has(tabId))
      .map((tabId) => ({
        tabId,
        grant: grants.get(tabId),
        lent: lentTabs.has(tabId),
        keepOpen: keepOpenTabs.has(tabId),
      }));
    if (tabs.length) await chrome.storage.session.set({ [TABS_KEY]: tabs });
    else await chrome.storage.session.remove(TABS_KEY);
  });
}

function forgetTab(tabId: number): void {
  for (const [popup, opener] of popupOpeners) {
    if (opener.opener === tabId) popupOpeners.delete(popup);
  }
  void stopObservation(tabId);
  network.forget(tabId);
  grants.delete(tabId);
  agentTabs.delete(tabId);
  lentTabs.delete(tabId);
  keepOpenTabs.delete(tabId);
  handedOffTabs.delete(tabId);
  handoffCards.delete(tabId);
  saveTabs();
}

async function restoreTabs(): Promise<void> {
  const saved = (await chrome.storage.session.get(TABS_KEY))[TABS_KEY];
  if (!Array.isArray(saved) || !saved.length) return;
  await Promise.all(
    saved.map(async (entry: unknown) => {
      if (!isJsonObject(entry) || typeof entry.tabId !== "number") return;
      const { tabId } = entry;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const attached = await Promise.race([
        chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo").then(
          () => true,
          () => false,
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      if (!attached) {
        await setTabBadge(tabId, "");
        return;
      }
      agentTabs.add(tabId);
      if (entry.lent === true) lentTabs.add(tabId);
      else if (typeof entry.grant === "string") grants.set(tabId, entry.grant);
      if (entry.keepOpen === true) keepOpenTabs.add(tabId);
    }),
  );
  saveTabs();
}

// ---- commands -------------------------------------------------------------------

async function handleCommand(
  current: WebSocket,
  command: {
    id?: unknown;
    method?: unknown;
    params?: unknown;
  },
): Promise<void> {
  const id = typeof command.id === "number" ? command.id : undefined;
  const method = typeof command.method === "string" ? command.method : "";
  const params = isJsonObject(command.params) ? command.params : undefined;
  if (id === undefined) return;
  try {
    const result = await run(current, method, params);
    if (socket === current && trusted && current.readyState === WebSocket.OPEN)
      current.send(JSON.stringify({ id, result: result ?? {} }));
  } catch (error) {
    if (socket === current) send({ id, error: text(error) });
  }
}

async function run(
  current: WebSocket,
  method: string,
  params: Record<string, unknown> | undefined,
): Promise<unknown> {
  // A toolbar take-back or debugger detach can race a command already on the wire.
  if (params?.tabId !== undefined && !agentTabs.has(numberParam(params, "tabId")))
    throw new Error("Synara does not own this tab.");
  switch (method) {
    case "ping":
      await chrome.runtime.getPlatformInfo().catch(() => undefined);
      return {};
    case "debugger.attach": {
      const tabId = numberParam(params, "tabId");
      await chrome.debugger.attach({ tabId }, "1.3");
      if (socket !== current || !agentTabs.has(tabId)) {
        await chrome.debugger.detach({ tabId }).catch(() => undefined);
        throw new Error("The tab was released during attachment.");
      }
      handedOffTabs.delete(tabId);
      handoffCards.delete(tabId);
      saveTabs();
      await setTabBadge(tabId, "S");
      // Observed in the worker: requests are summarised here rather than pushed
      // over the socket one event at a time.
      await observeTab(tabId);
      return {};
    }
    case "debugger.detach": {
      const tabId = numberParam(params, "tabId");
      const keep = params?.keep === true;
      // Detachment can clear the lending record before badge cleanup completes.
      const lent = lentTabs.has(tabId);
      if (keep) {
        void stopObservation(tabId);
        handedOffTabs.add(tabId);
        saveTabs();
      }
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        /* Already detached. */
      }
      if (socket !== current) return {};
      await setTabBadge(tabId, "");
      if (!keep && socket === current) {
        forgetTab(tabId);
        if (!lent) await ungroupTab(tabId);
      }
      return {};
    }
    case "debugger.readPage": {
      // Keep the tab checks and isolated-world read in one relay round trip.
      // A changed address goes back to the desktop for a fresh policy decision.
      const tabId = numberParam(params, "tabId");
      const expected = stringParam(params, "url");
      const matches = async () => {
        const tab = await chrome.tabs.get(tabId);
        if (socket !== current || !trusted || !agentTabs.has(tabId) || handedOffTabs.has(tabId))
          throw new Error("Tab released during read.");
        return tab.url === expected && (!tab.pendingUrl || tab.pendingUrl === expected);
      };
      if (!(await matches())) return { changed: true };
      const frameId = stringParam(params, "frameId");
      const world = await chrome.debugger
        .sendCommand({ tabId }, "Page.createIsolatedWorld", {
          frameId,
          worldName: "synara-browser",
        })
        .catch((error: unknown) => {
          if (/No frame for given id|Frame with the given id was not found/i.test(text(error)))
            return null;
          throw error;
        });
      if (!world || !(await matches())) return { changed: true };
      if (!("executionContextId" in world) || !Number.isInteger(world.executionContextId))
        throw new Error("Cannot inspect this document.");
      const response = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
        contextId: world.executionContextId,
        expression: stringParam(params, "expression"),
        returnByValue: true,
        awaitPromise: false,
        userGesture: false,
      });
      if (
        !isJsonObject(response) ||
        response.exceptionDetails ||
        !isJsonObject(response.result) ||
        !isJsonObject(response.result.value)
      )
        throw new Error("Could not read the page in the isolated world.");
      return { page: response.result.value };
    }
    case "debugger.sendCommand": {
      const tabId = numberParam(params, "tabId");
      // The screen is the person's until they press Continue. Refuse here, in the
      // browser, so no caller and no racing command can read a password prompt.
      if (handedOffTabs.has(tabId))
        throw new Error(
          "The tab is with the person. Call synara_browser_handoff again when they press Continue.",
        );
      const cdpMethod = stringParam(params, "method");
      const cdpParams = isJsonObject(params?.params) ? params.params : {};
      return await chrome.debugger.sendCommand({ tabId }, cdpMethod, cdpParams);
    }
    case "tabs.adopt": {
      const opener = numberParam(params, "tabId");
      const origin = stringParam(params, "origin");

      const candidates = [...popupOpeners].filter(
        ([, entry]) => entry.opener === opener && Date.now() - entry.created < 60000,
      );
      const candidate = candidates.length === 1 ? candidates[0] : undefined;
      if (!candidate)
        throw new Error("Expected one recent popup. Ask the person to lend it from the toolbar.");
      const [id, entry] = candidate;
      const [source, popup] = await Promise.all([chrome.tabs.get(opener), chrome.tabs.get(id)]);
      if (
        socket !== current ||
        !trusted ||
        !agentTabs.has(opener) ||
        handedOffTabs.has(opener) ||
        lentTabs.has(opener) ||
        agentTabs.has(id) ||
        popupOpeners.get(id) !== entry ||
        [source, popup].some(
          (tab) =>
            !tab.url ||
            new URL(tab.url).origin !== origin ||
            (tab.pendingUrl && tab.pendingUrl !== tab.url),
        )
      )
        throw new Error("Popup unavailable. Ask the person to lend it from the toolbar.");

      popupOpeners.delete(id);
      agentTabs.add(id);
      return { tabId: id };
    }
    case "tabs.create": {
      const url = typeof params?.url === "string" && params.url !== "" ? params.url : "about:blank";
      const tab = await chrome.tabs.create({ url, active: false });
      if (tab.id === undefined) throw new Error("The browser opened no tab");
      const group = typeof params?.group === "string" ? params.group : undefined;
      if (socket !== current) return {};
      if (params?.keepOpen === true) keepOpenTabs.add(tab.id);
      if (params?.agent === true) agentTabs.add(tab.id);
      if (group) await groupTab(tab.id, group, tab.windowId);
      return { tabId: tab.id };
    }
    case "tabs.remove": {
      const tabId = numberParam(params, "tabId");
      if (lentTabs.has(tabId)) throw new Error("A lent tab belongs to the person.");
      await ungroupTab(tabId);
      if (!agentTabs.has(tabId) || lentTabs.has(tabId) || socket !== current)
        throw new Error("Tab was released.");
      await chrome.tabs.remove(tabId);
      forgetTab(tabId);
      return {};
    }
    case "tabs.keepOpen": {
      const tabId = numberParam(params, "tabId");
      if (typeof params?.grant === "string" && !lentTabs.has(tabId))
        grants.set(tabId, params.grant);
      if (params?.keepOpen === false) keepOpenTabs.delete(tabId);
      else keepOpenTabs.add(tabId);
      saveTabs();
      return { keepOpen: keepOpenTabs.has(tabId) };
    }
    case "observe.start": {
      const tabId = numberParam(params, "tabId");
      const origin = stringParam(params, "origin");
      const ms = numberParam(params, "seconds") * 1000;
      const demo = params?.capability === "demonstrate";
      const tab = await chrome.tabs.get(tabId);
      if (
        !tab.url ||
        new URL(tab.url).origin !== origin ||
        handedOffTabs.has(tabId) ||
        observations.has(tabId) ||
        ms < 1000 ||
        ms > 30000 ||
        socket !== current ||
        !agentTabs.has(tabId)
      )
        throw new Error("Observation unavailable.");
      const id = crypto.randomUUID();
      const entry: Observation = {
        id,
        origin,
        demo,
        started: Date.now(),
        messages: [],
        timer: setTimeout(() => void stopObservation(tabId, id), ms + 3000),
      };
      observations.set(tabId, entry);
      try {
        if (demo) {
          const result = await chrome.scripting.executeScript({
            target: { tabId },
            func: observeClicks,
            args: ["start", id, origin, ms],
          });
          if (!result[0]?.result) throw new Error("Could not start demonstration.");
        } else {
          const tree = await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
          if (
            !isJsonObject(tree) ||
            !isJsonObject(tree.frameTree) ||
            !isJsonObject(tree.frameTree.frame) ||
            typeof tree.frameTree.frame.id !== "string"
          )
            throw new Error("Page unavailable.");
          entry.frameId = tree.frameTree.frame.id;
          entry.started = Date.now();
          await chrome.debugger.sendCommand({ tabId }, "Runtime.enable");
        }
        return { id };
      } catch (error) {
        await stopObservation(tabId, id);
        throw error;
      }
    }
    case "observe.read": {
      const tabId = numberParam(params, "tabId");
      const id = stringParam(params, "id");
      const entry = observations.get(tabId);
      const tab = await chrome.tabs.get(tabId);
      if (
        !entry ||
        entry.id !== id ||
        !tab.url ||
        new URL(tab.url).origin !== entry.origin ||
        handedOffTabs.has(tabId) ||
        observations.get(tabId) !== entry
      )
        throw new Error("Observation ended.");
      if (!entry.demo) return { messages: entry.messages };
      const result = await chrome.scripting.executeScript({
        target: { tabId },
        func: observeClicks,
        args: ["read", id, entry.origin, 0],
      });
      if (!Array.isArray(result[0]?.result)) throw new Error("Document changed.");
      return { clicks: result[0].result };
    }
    case "observe.stop": {
      await stopObservation(numberParam(params, "tabId"), stringParam(params, "id"));
      return {};
    }
    case "network.quiet": {
      const tabId = numberParam(params, "tabId");
      if (!agentTabs.has(tabId) || handedOffTabs.has(tabId)) throw new Error("Tab unavailable.");
      return { quiet: network.quiet(tabId) };
    }
    case "network.list": {
      const tabId = numberParam(params, "tabId");
      if (handedOffTabs.has(tabId)) throw new Error("The tab is with the person.");
      return { requests: network.summarize(tabId, params?.limit, params?.failedOnly) };
    }
    case "tabs.inspect": {
      const tabId = numberParam(params, "tabId");
      const tab = await chrome.tabs.get(tabId);
      return {
        url: tab.url,
        pendingUrl: tab.pendingUrl,
        hasUnownedPopup: [...popupOpeners.values()].some((item) => item.opener === tabId),
      };
    }
    case "tabs.list": {
      const tabs = await chrome.tabs.query({});
      return {
        tabs: tabs
          .filter((tab) => tab.id !== undefined && agentTabs.has(tab.id))
          .map((tab) => ({
            tabId: tab.id,
            url: tab.url ?? "",
            title: tab.title ?? "",
            ...(tab.groupId !== undefined ? { groupId: tab.groupId } : {}),
          })),
      };
    }
    case "pageStatus.set": {
      const tabId = numberParam(params, "tabId");
      const message =
        typeof params?.message === "string" ? params.message : "Finish here, then press Continue.";
      const handoffId = typeof params?.handoffId === "string" ? params.handoffId : "";
      const state = typeof params?.state === "string" ? params.state : "waiting";
      if (!handedOffTabs.has(tabId)) return {};
      const url = stringParam(params, "url");
      if (state === "waiting") handoffCards.set(tabId, handoffId);
      else {
        if (handoffCards.get(tabId) !== handoffId) return {};
        handoffCards.delete(tabId);
      }
      await injectOverlay(tabId, message, handoffId, state, url);
      return {};
    }
    case "pageStatus.clear": {
      const tabId = numberParam(params, "tabId");
      await chrome.scripting
        .executeScript({ target: { tabId }, func: hideHandoffCard })
        .catch(() => undefined);
      return {};
    }
    case "action.setBadge": {
      const badge = typeof params?.text === "string" ? params.text : "";
      await chrome.action.setBadgeText({ text: badge });
      return {};
    }
    case "settings.get":
      return { keepOpen: [...keepOpenTabs] };
    default:
      throw new Error(`Unsupported command: ${method}`);
  }
}

/**
 * Draws the card, retrying while the tab is still on about:blank or mid-navigation:
 * the document a tab shows right after `tabs.create` is not yet one the extension
 * may script.
 */
async function injectOverlay(
  tabId: number,
  message: string,
  handoffId: string,
  state: string,
  url: string,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (
      !trusted ||
      !handedOffTabs.has(tabId) ||
      (state === "waiting" ? handoffCards.get(tabId) !== handoffId : handoffCards.has(tabId))
    )
      return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: showHandoffCard,
        args: [message, handoffId, state, url],
      });
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not show the handoff card");
}

async function setTabBadge(tabId: number, badge: string): Promise<void> {
  await chrome.action.setBadgeText({ tabId, text: badge }).catch(() => undefined);
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#1971c2" }).catch(() => undefined);
}

async function groupTab(tabId: number, title: string, windowId: number | undefined): Promise<void> {
  const groupId = await chrome.tabs
    .group({
      tabIds: [tabId],
      ...(windowId === undefined ? {} : { createProperties: { windowId } }),
    })
    .catch(() => undefined);
  if (groupId === undefined) return;
  await chrome.tabGroups.update(groupId, { title, color: "blue" }).catch(() => undefined);
}

async function ungroupTab(tabId: number): Promise<void> {
  await chrome.tabs.ungroup(tabId).catch(() => undefined);
}

// ---- connection -------------------------------------------------------------------

function schedule(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    transition(connect);
  }, retryDelay);
  retryDelay = Math.min(RETRY_MAX_MS, Math.round(retryDelay * 1.6));
}

async function connect(): Promise<void> {
  if (socket) return;
  const using = await credential();
  if (!using) {
    await setBadge(false);
    return;
  }
  const configured = await relayPort();
  const base = 19990 + (configured % 10);
  const pool =
    using.token && base >= 19995 && configured >= base && configured <= base + 30
      ? [base, base + 10, base + 20, base + 30]
      : [configured];
  const port = pool[(pool.indexOf(configured) + connectionAttempt++) % pool.length]!;
  const current = new WebSocket(`ws://127.0.0.1:${port}${EXTENSION_PATH}`);
  // A listener can accept TCP without completing the WebSocket upgrade.
  const opening = setTimeout(() => {
    if (current.readyState === WebSocket.CONNECTING) current.close();
  }, CONNECT_TIMEOUT_MS);
  socket = current;
  trusted = false;
  current.addEventListener("open", () => {
    clearTimeout(opening);
    transition(async () => {
      if (socket !== current) return;
      confirming = false;
      await hello(current).catch(() => current.close(4006, "Hello failed"));
    });
  });
  current.addEventListener("message", (event: MessageEvent) => {
    if (socket !== current || current.readyState !== WebSocket.OPEN) return;
    const data = typeof event.data === "string" ? event.data : "";
    const message = parseMessage(data);
    if (message?.method === "welcome") {
      // Honoured only on a socket this worker has already proved itself on, so a
      // program posing as the relay cannot talk the extension into trusting it.
      if (confirming) {
        confirming = false;
        void onWelcome(current);
      }
      return;
    }
    if (!trusted) {
      transition(async () => {
        if (socket === current)
          await verify(current, data).catch(() => current.close(4006, "Pairing failed"));
      });
      return;
    }
    if (message && typeof message.id === "number") {
      void handleCommand(current, message);
    }
  });
  current.addEventListener("close", (event: CloseEvent) => {
    clearTimeout(opening);
    transition(async () => {
      if (socket !== current) return;
      const wasTrusted = trusted;
      socket = undefined;
      trusted = false;
      for (const tabId of observations.keys()) void stopObservation(tabId);
      confirming = false;
      handshake = undefined;
      await setBadge(false);
      if (event.code === 4001 && wasTrusted) {
        if (/revoked/i.test(event.reason)) {
          await releaseTabs();
          await chrome.storage.local.set({
            [PAIRING_ERROR_KEY]: "Pairing revoked in Synara. Pair this browser again to reconnect.",
          });
          await chrome.storage.local.remove([TOKEN_KEY, PAIRING_CODE_KEY]);
        }
        return;
      }
      if (event.code === 4003 && /protocol incompatible/i.test(event.reason)) {
        await chrome.storage.local.set({
          [PAIRING_ERROR_KEY]: /extension-older/i.test(event.reason)
            ? "Update the Synara Browser extension to reconnect."
            : "Update Synara to reconnect.",
        });
      }
      if (event.code === 4006) {
        const reason =
          event.reason.trim() || "Pairing failed: make a new code in Synara and try again.";
        const token = await stored<string>(TOKEN_KEY);
        const retryableToken = /timed out|did not pair/i.test(reason);
        await chrome.storage.local.set({
          [PAIRING_ERROR_KEY]:
            token && !retryableToken
              ? "Pairing is no longer valid. Pair this browser again from Synara settings."
              : reason,
        });
        await chrome.storage.local.remove(PAIRING_CODE_KEY);
        if (!token) return;
        if (!retryableToken && pool.length === 1) {
          await releaseTabs();
          await chrome.storage.local.remove(TOKEN_KEY);
          return;
        }
      }
      if (pool.length > 1 && connectionAttempt % pool.length) retryDelay = RETRY_MIN_MS;
      schedule();
    });
  });
}

// Pairing belongs to one desktop flavor. Never announce the old relay's tabs to another.
async function releaseTabs(): Promise<void> {
  const current = socket;
  connectionAttempt = 0;
  socket = undefined;
  trusted = false;
  handshake = undefined;
  confirming = false;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = undefined;
  current?.close(1000, "Pairing changed");
  await Promise.all([...agentTabs].map((tabId) => returnAgentTab(tabId, "pairing-changed")));
  keepOpenTabs.clear();
  handedOffTabs.clear();
  await setBadge(false);
}

// ---- toolbar, events, lifecycle ----------------------------------------------------

// The first event can itself be a take-back. Apply it after restoring, before connecting.
transition(restoreTabs);
const restored = transitions;

async function returnAgentTab(tabId: number, reason: string): Promise<void> {
  const lent = lentTabs.has(tabId);
  forgetTab(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
  await setTabBadge(tabId, "");
  if (!lent) await ungroupTab(tabId).catch(() => undefined);
  send({ method: "debugger.detached", params: { tabId, reason } });
}

chrome.action.onClicked.addListener(async (tab) => {
  await restored;
  const tabId = tab.id;
  if (tabId === undefined) return;
  const current = socket;
  if (agentTabs.has(tabId)) {
    void returnAgentTab(tabId, "lent-tab-returned");
    return;
  }
  if (!trusted || !current) {
    void chrome.runtime.openOptionsPage();
    return;
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    await setTabBadge(tabId, "!");
    console.warn("Synara Browser could not lend this tab:", text(error));
    return;
  }
  if (socket !== current) {
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    return;
  }

  popupOpeners.delete(tabId);
  agentTabs.add(tabId);
  lentTabs.add(tabId);
  await observeTab(tabId);
  saveTabs();
  await setTabBadge(tabId, "S");
  if (socket === current && lentTabs.has(tabId))
    send({ method: "debugger.attached", params: { tabId, agent: false } });
});

async function observeTab(tabId: number): Promise<void> {
  await Promise.all(
    ["Network.enable", "Page.enable"].map((method) =>
      chrome.debugger.sendCommand({ tabId }, method, {}).catch(() => undefined),
    ),
  );
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined || !agentTabs.has(source.tabId)) return;
  if (handedOffTabs.has(source.tabId)) return;
  if (method.startsWith("Network.")) {
    network.record(source.tabId, method, isJsonObject(params) ? params : {});
    return;
  }
  // Never relay a download URL, local path, or other raw debugger payload.
  const fields = isJsonObject(params) ? params : {};
  const observer = observations.get(source.tabId);
  if (observer && !observer.demo) {
    const context = fields.context;
    if (
      method === "Runtime.executionContextCreated" &&
      isJsonObject(context) &&
      isJsonObject(context.auxData) &&
      context.auxData.frameId === observer.frameId &&
      context.auxData.isDefault === true &&
      context.origin === observer.origin &&
      typeof context.id === "number"
    )
      observer.contextId = context.id;
    if (
      method === "Runtime.consoleAPICalled" &&
      observer.contextId !== undefined &&
      fields.executionContextId === observer.contextId &&
      typeof fields.timestamp === "number" &&
      fields.timestamp >= observer.started &&
      observer.messages.length < 100
    )
      observer.messages.push(consoleText(fields.args));
  }
  let summary: JsonObject;
  if (
    method === "Page.fileChooserOpened" &&
    typeof fields.backendNodeId === "number" &&
    typeof fields.frameId === "string"
  ) {
    summary = {
      frameId: fields.frameId,
      backendNodeId: fields.backendNodeId,
      mode: fields.mode === "selectMultiple" ? "selectMultiple" : "selectSingle",
    };
  } else if (method === "Page.windowOpen") summary = {};
  else if (method === "Page.downloadWillBegin" && typeof fields.guid === "string") {
    summary = {
      guid: fields.guid,
      suggestedFilename:
        typeof fields.suggestedFilename === "string" ? fields.suggestedFilename.slice(0, 255) : "",
    };
  } else if (method === "Page.downloadProgress" && typeof fields.guid === "string") {
    summary = {
      guid: fields.guid,
      state: typeof fields.state === "string" ? fields.state : "",
      receivedBytes: typeof fields.receivedBytes === "number" ? fields.receivedBytes : 0,
    };
  } else return;
  send({ method: "debugger.event", params: { tabId: source.tabId, method, params: summary } });
});

chrome.debugger.onDetach.addListener(async (source, reason) => {
  await restored;
  const tabId = source.tabId;
  if (tabId === undefined || !agentTabs.has(tabId)) return;
  // A handoff releases the debugger on purpose: the tab stays the agent's so it can
  // pick it up again once the person presses Continue.
  const keep = handedOffTabs.has(tabId);
  if (!keep) forgetTab(tabId);
  void setTabBadge(tabId, "");
  send({ method: "debugger.detached", params: { tabId, reason, ...(keep ? { keep: true } : {}) } });
});

chrome.webNavigation.onCreatedNavigationTarget.addListener(
  ({ sourceTabId, sourceFrameId, tabId }) => {
    if (
      !trusted ||
      sourceFrameId !== 0 ||
      !agentTabs.has(sourceTabId) ||
      handedOffTabs.has(sourceTabId) ||
      lentTabs.has(sourceTabId)
    )
      return;
    popupOpeners.set(tabId, { opener: sourceTabId, created: Date.now() });
  },
);

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") void stopObservation(tabId);
  const handoffId = handoffCards.get(tabId);
  if (change.status === "complete" && handoffId && handedOffTabs.has(tabId))
    send({ method: "pageStatus", params: { tabId, handoffId, state: "navigated" } });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  popupOpeners.delete(tabId);
  await restored;
  if (!agentTabs.has(tabId)) return;
  forgetTab(tabId);
  send({ method: "tabs.removed", params: { tabId } });
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await restored;
  if (observations.get(tabId)?.demo) return;
  // Clicking into an agent-opened tab returns it to the person. Handed-off tabs are
  // the exception: the person must be able to use the page and press Continue.
  if (!agentTabs.has(tabId) || lentTabs.has(tabId) || handedOffTabs.has(tabId)) return;
  void returnAgentTab(tabId, "agent-tab-clicked");
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!isJsonObject(message) || message.type !== "synara.continue") return undefined;
  const handoffId = typeof message.handoffId === "string" ? message.handoffId : "";
  const tabId = sender.tab?.id;
  if (sender.frameId !== 0 || tabId === undefined || !handedOffTabs.has(tabId)) return undefined;
  if (!trusted || handoffCards.get(tabId) !== handoffId) return undefined;
  handoffCards.delete(tabId);
  send({ method: "pageStatus", params: { state: "attached", handoffId, tabId } });
  return undefined;
});

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (!isJsonObject(message) || message.type !== "synara.status") return undefined;
  void (async () => {
    const port = await relayPort();
    const using = await credential();
    const pairingError = await stored<string>(PAIRING_ERROR_KEY);
    respond({
      connected: trusted && socket?.readyState === WebSocket.OPEN,
      port,
      paired: Boolean(using?.token),
      pairing: Boolean(using?.code),
      pairingError: typeof pairingError === "string" ? pairingError : "",
      agentTabs: [...agentTabs],
      version: chrome.runtime.getManifest().version,
    });
  })();
  return true;
});

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (!isJsonObject(message)) return undefined;
  if (message.type === "synara.reconnect") {
    transition(async () => {
      retryDelay = RETRY_MIN_MS;
      if (socket) socket.close(1000, "Reconnect requested");
      else await connect();
      respond();
    });
    return true;
  }
  if (message.type !== "synara.pair" && message.type !== "synara.unpair") return undefined;
  const code = message.type === "synara.pair" ? normalizePairingCode(message.code) : undefined;
  if (message.type === "synara.pair" && !code) return undefined;
  transition(async () => {
    try {
      // Tell the connected desktop to forget this profile before dropping its token.
      // Local unpairing also works when that desktop is offline.
      send({ method: "unpair" });
      await releaseTabs();
      await chrome.storage.local.remove([TOKEN_KEY, PAIRING_CODE_KEY, PAIRING_ERROR_KEY]);
      if (code) {
        const port = validRelayPort(message.port) ? message.port : DEFAULT_PORT;
        await chrome.storage.local.set({ [PAIRING_CODE_KEY]: code, [PORT_KEY]: port });
        retryDelay = RETRY_MIN_MS;
        await connect();
      }
    } finally {
      respond();
    }
  });
  return true;
});

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME && !trusted) transition(connect);
});
chrome.runtime.onStartup.addListener(() => transition(connect));
chrome.runtime.onInstalled.addListener(() => transition(connect));
transition(connect);
