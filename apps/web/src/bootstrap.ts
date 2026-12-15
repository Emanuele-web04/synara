// FILE: bootstrap.ts
// Purpose: Completes synchronous renderer storage migration before any app store can hydrate.

import "./storageOriginMigration";

import { isElectron } from "./env";
import { executionNamespace, readExecutionContext } from "./lib/hosts/executionContext";
import { readWorkspaceFrame, workspaceRoute } from "./lib/hosts/workspaceFrame";
import {
  addWorkspaceSession,
  parseWorkspaceHost,
  restoreWorkspaceSessions,
} from "./lib/hosts/workspaceSessions";
import { clearLegacyActiveHost, readLegacyActiveHost } from "./lib/hosts/activeHost";
import { readVerifiedControllerForRecovery } from "./lib/hosts/controllerRecovery";
import { migrateLocalComposerImageBlobs } from "./lib/composerImageBlobStore";
import {
  bootstrapExecutionContext,
  prefetchLocalStartupStreams,
} from "./lib/hosts/connectionClients";
import { readSidebarUiState } from "./components/Sidebar.uiState";
import { IS_QUICK_CHAT_SURFACE } from "./quickChatSurface";
import { deactivateHost } from "./lib/hosts/activeHost";
import { bootstrapSignedOutScreen } from "./authSignedOut";
import { bootstrapPairingSession } from "./pairingBootstrap";

// Starts downloading and V8-compiling the post-connect boot chunks + CSS while
// `bootstrapExecutionContext()` waits for the backend WebSocket handshake.
function preloadBootAssets(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="synara-boot-preload"]');
  if (!meta?.content) return;
  let manifest: { js?: unknown; css?: unknown };
  try {
    manifest = JSON.parse(meta.content) as { js?: unknown; css?: unknown };
  } catch {
    return;
  }
  const head = document.head;
  if (!head) return;
  const fragment = document.createDocumentFragment();
  if (Array.isArray(manifest.css)) {
    for (const href of manifest.css) {
      if (typeof href !== "string") continue;
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "style";
      link.crossOrigin = "";
      link.href = href;
      fragment.append(link);
    }
  }
  if (Array.isArray(manifest.js)) {
    for (const href of manifest.js) {
      if (typeof href !== "string") continue;
      const link = document.createElement("link");
      link.rel = "modulepreload";
      link.crossOrigin = "";
      link.href = href;
      fragment.append(link);
    }
  }
  head.append(fragment);
}

// Start the direct chat subscription with the shell, even if the previously
// visited chat differs. Never speculate across execution scopes or on a Space landing.
function readStartupThreadId(): string | null {
  // The quick chat window opens no thread.
  if (IS_QUICK_CHAT_SURFACE) return null;
  const scope = window.history.state?.synaraExecution;
  if (scope && scope !== executionNamespace()) return null;
  const { hash, pathname, search } = window.location;
  const [path, query] = isElectron
    ? (hash.startsWith("#/") ? hash.slice(1) : "/").split("?", 2)
    : [pathname, search];
  if (!path || new URLSearchParams(query).has("space")) return null;
  // New chat ids are UUIDs. Restrict speculative reads to this shape so static
  // routes like /settings never open a thread stream.
  if (/^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(path)) return path.slice(1);
  if (path !== "/" && path.indexOf("/", 1) !== -1) return null;
  const remembered = readSidebarUiState().lastThreadRoute?.threadId?.trim();
  return remembered && (path === "/" || path === `/${remembered}`) ? remembered : null;
}

if (!bootstrapSignedOutScreen()) {
  void bootstrapPairingSession().then((result) => {
    if (result === "not-pairing") {
      let executionContextReady = false;
      const executionContextPromise = bootstrapExecutionContext().then(() => {
        executionContextReady = true;
      });
      preloadBootAssets();
      // Let styles load alongside the stateless UI modules. Yield between modules so
      // the backend handshake and the main import can take priority.
      void import("./bootWarmupCss").catch(() => undefined);
      void (async () => {
        if (executionContextReady) return;
        await import("./bootWarmupCore");
        if (executionContextReady) return;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (!executionContextReady) await import("./bootWarmupRouter");
      })().catch(() => undefined);
      return executionContextPromise
        .then(() => {
          if (!readWorkspaceFrame()) {
            restoreWorkspaceSessions();
            const legacy = readLegacyActiveHost();
            if (legacy) {
              const host = parseWorkspaceHost(legacy);
              let route = "/settings?section=connections";
              if (
                host &&
                readExecutionContext()?.controller.capabilities.remoteConnections === true
              ) {
                addWorkspaceSession(host);
                const path =
                  window.location.hash.slice(1) ||
                  window.location.pathname + window.location.search;
                route = workspaceRoute(host.executionScope.environmentId, path);
              }
              window.history.replaceState(
                {},
                "",
                window.location.protocol === "file:" ? `#${route}` : route,
              );
              clearLegacyActiveHost();
            } else {
              prefetchLocalStartupStreams(readStartupThreadId());
            }
          }
          return migrateLocalComposerImageBlobs();
        })
        .then(() => import("./main"))
        .catch((error: unknown) => {
          readWorkspaceFrame()?.fail(
            error instanceof Error ? error.message : "This computer is unavailable.",
          );
          const main = document.createElement("main");
          main.style.cssText = "font:16px system-ui;max-width:32rem;margin:12vh auto;padding:2rem";
          const cached = readVerifiedControllerForRecovery();
          const title = document.createElement("h1");
          const label = readWorkspaceFrame()?.host.hostName ?? cached?.label;
          title.textContent = label
            ? `${label} · connection unavailable`
            : "Connection unavailable";
          const detail = document.createElement("p");
          detail.textContent =
            error instanceof Error ? error.message : "The execution host could not be verified.";
          const local = document.createElement("button");
          local.textContent = "Return to this computer";
          local.addEventListener("click", deactivateHost);
          const retry = document.createElement("button");
          retry.textContent = "Retry";
          retry.addEventListener("click", () => window.location.reload());
          main.append(title, detail, local, retry);
          document.body.replaceChildren(main);
        });
    }
  });
}
