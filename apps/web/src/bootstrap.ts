import { readExecutionContext } from "./lib/hosts/executionContext";
import { readWorkspaceFrame, workspaceRoute } from "./lib/hosts/workspaceFrame";
import {
  addWorkspaceSession,
  parseWorkspaceHost,
  restoreWorkspaceSessions,
} from "./lib/hosts/workspaceSessions";
import { clearLegacyActiveHost, readLegacyActiveHost } from "./lib/hosts/activeHost";
import { readVerifiedControllerForRecovery } from "./lib/hosts/controllerRecovery";
// FILE: bootstrap.ts
// Purpose: Completes synchronous renderer storage migration before any app store can hydrate.

import "./storageOriginMigration";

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

// The thread the app will open first: the remembered one when booting onto `/` (the app
// restores it) or onto that thread's own route. Mirrors `speculativeRestoredThreadId`.
function readStartupThreadId(): string | null {
  // The quick chat window opens no thread.
  if (IS_QUICK_CHAT_SURFACE) return null;
  const remembered = readSidebarUiState().lastThreadRoute?.threadId?.trim();
  if (!remembered) return null;
  // The desktop app uses hash history: no hash yet is the root route.
  const usesHashHistory = !/^https?:$/.test(window.location.protocol);
  const path = usesHashHistory
    ? window.location.hash.startsWith("#/")
      ? window.location.hash.slice(1).split("?")[0]
      : "/"
    : window.location.pathname;
  return path === "/" || path === `/${remembered}` ? remembered : null;
}

if (!bootstrapSignedOutScreen()) {
  void bootstrapPairingSession().then((result) => {
    if (result === "not-pairing") {
      let executionContextReady = false;
      const executionContextPromise = bootstrapExecutionContext().then(() => {
        executionContextReady = true;
      });
      preloadBootAssets();
      // Evaluate pure, stateless stylesheets and UI libraries in small yielded
      // slices while waiting for the backend handshake so `whenBackendReady` /
      // WebSocket connect and `import("./main")` never stall behind one big task.
      const yieldToMain = () =>
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, 0);
        });
      void (async () => {
        for (const warm of [
          () => import("./bootWarmupCss"),
          () => import("./bootWarmupCore"),
          () => import("./bootWarmupRouter"),
        ]) {
          if (executionContextReady) return;
          try {
            await warm();
          } catch {
            return;
          }
          await yieldToMain();
        }
      })();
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
