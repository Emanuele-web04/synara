import type { DesktopScreenEdge, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { quickChatPrivateApps } from "@synara/shared/quickChatPrivateApps";

import { APP_DISPLAY_NAME } from "../branding";
import { Button } from "../components/ui/button";
import { PortalContainerProvider } from "../components/ui/portalContainer";
import { useAppSettings } from "../appSettings";
import { useTranslation } from "../i18n";
import { resolveShortcutCommand } from "../keybindings";
import { hasOpenDismissibleOverlay } from "../lib/editableEventTarget";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";
import { cn } from "../lib/utils";
import { useComposerDraftStore } from "../composerDraftStore";
import { mateByThreadId } from "../mates/matesState.logic";
import { useMatesStore } from "../mates/matesStore";
import { useStore } from "../store";
import { retainThreadDetailSubscription } from "../threadDetailSubscriptionRetention";
import type { SwitcherPane } from "./MiniChatSwitcher";
import { acquireMiniChatWindow, type MiniChatWindowHost } from "./miniChatWindow";
import type { QuickChatPicks } from "./quickChatPicks";
import type { QuickChatTarget } from "./quickChatTargets";
import { shouldCloseQuickChatOnEscape } from "./quickDraft";

// The chat is the app's heaviest surface; it loads with the chat route, not the root.
const ChatView = lazy(() => import("../components/ChatView"));
const MiniChatMate = lazy(() => import("./MiniChatMate"));
const MiniChatEdge = lazy(() => import("./MiniChatEdge"));
const MiniChatControls = lazy(() => import("./MiniChatControls"));
const MiniChatSwitcher = lazy(() => import("./MiniChatSwitcher"));
const QuickChatMark = lazy(() =>
  import("./MiniChatSwitcher").then((module) => ({ default: module.QuickChatMark })),
);

/** The outline and the name at the pointer, when nobody with a color is asked. */
const NEUTRAL_ACCENT = "#8d8d96";

const PILL_SELECTOR = "[data-chat-composer-column]";
const HANGS_BELOW_SELECTOR =
  "[data-mini-chat-switcher], [data-composer-command-menu], [data-chat-column-banner]";
/** `--mini-chat-gap` in index.css. */
const HANGS_BELOW_GAP = 7;

const TAKE_TIMEOUT_MS = 1_500;

export interface MiniChatRequest {
  readonly threadId: ThreadId;
  /** Opened by the quick chat shortcut: it starts as one line, for a new chat or for a mate. */
  readonly quick: boolean;
  readonly picks: QuickChatPicks;
}

export function MiniChat({
  request,
  onStep,
  onChoose,
  onClosed,
}: {
  request: MiniChatRequest;
  onStep: (direction: 1 | -1) => void;
  /** `carry`: nothing was asked yet, so what was typed and pointed at goes along. */
  onChoose: (target: QuickChatTarget, carry: boolean) => void;
  onClosed: () => void;
}) {
  const { threadId, quick, picks } = request;
  const mate = useMatesStore((store) => mateByThreadId(store.data, threadId));
  const hasMates = useMatesStore((store) => store.data.mates.length > 0);
  const [edge, setEdge] = useState<DesktopScreenEdge | null>(null);
  const [host, setHost] = useState<MiniChatWindowHost | null>(null);
  const started = useStore((store) => store.threadShellById?.[threadId] !== undefined);
  // A new chat (the quick chat shortcut) is a draft until its first message is sent.
  const isDraft = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[threadId] !== undefined,
  );
  // Once drawn, a chat stays drawn while its draft turns into a started chat.
  const drawnRef = useRef<ThreadId | null>(null);
  if (started || isDraft) drawnRef.current = threadId;
  const known = drawnRef.current === threadId;
  const askedAt = useStore(
    (store) => store.sidebarThreadSummaryById[threadId]?.latestHumanMessageAt ?? null,
  );
  const openedRef = useRef({ request, askedAt, started, asked: false });
  if (openedRef.current.request !== request) {
    openedRef.current = { request, askedAt, started, asked: false };
  }
  const opened = openedRef.current;
  // Kept: a chat that was asked something never shrinks back to one line on its own.
  opened.asked ||= opened.askedAt !== askedAt || (started && !opened.started);
  const { asked } = opened;
  const compact = known && (quick ? !asked : !started);
  const [switcher, setSwitcher] = useState<SwitcherPane | null>(null);

  // Messages and activity are only streamed for subscribed chats, and the main window
  // may be showing another one: hold this chat's for as long as the window draws it.
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);

  useEffect(() => {
    const acquired = acquireMiniChatWindow(APP_DISPLAY_NAME);
    if (!acquired) {
      onClosed();
      return;
    }
    const child = acquired.host.window;
    child.addEventListener("pagehide", onClosed);
    setHost(acquired.host);
    return () => {
      child.removeEventListener("pagehide", onClosed);
      setHost(null);
      acquired.release();
    };
  }, [onClosed]);

  useEffect(() => {
    if (host && known) window.desktopBridge?.miniChat?.setCompact(compact);
  }, [host, known, compact]);

  // Asked for again, or for another chat, while it is already open: come forward.
  const untuck = useCallback(() => {
    setEdge(null);
    void window.desktopBridge?.miniChat?.setTucked?.("open");
  }, []);
  const comeForward = useEffectEvent(() => {
    setSwitcher(null);
    if (edge) untuck();
    host?.window.focus();
  });
  useEffect(() => comeForward(), [host, request]);

  // A compact window is exactly its composer, and whatever hangs below it: who to ask, or the
  // composer's own menus. Main is told how tall that is.
  const [pillHeight, setPillHeight] = useState<number | null>(null);
  useEffect(() => {
    if (!host || !compact) return;
    const bridge = window.desktopBridge?.miniChat;
    // The observers have to be the mini chat window's own to see its layout.
    const child = host.window as Window & typeof globalThis;
    const report = () => {
      const composer = host.body.querySelector(PILL_SELECTOR);
      if (!composer) return;
      const height = composer.getBoundingClientRect().height;
      setPillHeight(height);
      const below = [...host.body.querySelectorAll(HANGS_BELOW_SELECTOR)].map(
        (element) => height + HANGS_BELOW_GAP + element.getBoundingClientRect().height,
      );
      bridge?.setCompactHeight?.(Math.ceil(Math.max(height, ...below)));
    };
    const sizes = new child.ResizeObserver(report);
    const observed = new Set<Element>();
    // The quick chat is called up to type. The chat's own focus handling follows the main
    // window, so the composer here is given the keyboard whenever this window has it
    // and nothing inside it does.
    const focusComposer = () => {
      const active = child.document.activeElement;
      if (!child.document.hasFocus() || (active && active !== child.document.body)) return;
      host.body.querySelector<HTMLElement>("[data-lexical-editor]")?.focus();
    };
    // The chat loads lazily and its menus come and go: follow what is there now.
    const find = () => {
      const current = new Set(
        host.body.querySelectorAll(`${PILL_SELECTOR}, ${HANGS_BELOW_SELECTOR}`),
      );
      for (const element of observed) {
        if (current.has(element)) continue;
        sizes.unobserve(element);
        observed.delete(element);
        report();
        focusComposer();
      }
      for (const element of current) {
        if (observed.has(element)) continue;
        observed.add(element);
        sizes.observe(element);
        if (element.matches(PILL_SELECTOR)) focusComposer();
      }
    };
    const mounts = new child.MutationObserver(find);
    mounts.observe(host.body, { childList: true, subtree: true });
    child.addEventListener("focus", focusComposer);
    find();
    return () => {
      child.removeEventListener("focus", focusComposer);
      mounts.disconnect();
      sizes.disconnect();
    };
  }, [host, compact]);

  const { settings } = useAppSettings();
  const [pointAgain, setPointAgain] = useState(false);
  const canPoint =
    settings.quickChatPointing && window.desktopBridge?.miniChat?.setPointing !== undefined;
  const pointing = canPoint && edge === null && ((quick && known && !asked) || pointAgain);
  const privateAppChoices = settings.quickChatPrivateAppChoices;
  useEffect(() => {
    const bridge = window.desktopBridge?.miniChat;
    if (!host || !pointing || !bridge?.setPointing || !bridge.onPointed) return;
    const child = host.window;
    // Asking without a click means asking about what is already lit up. It takes a moment to
    // arrive, and a message sent meanwhile waits for it.
    let taking: ReturnType<typeof setTimeout> | undefined;
    let sendWaits = false;
    const taken = () => {
      clearTimeout(taking);
      taking = undefined;
      if (!sendWaits) return;
      sendWaits = false;
      child.setTimeout(() =>
        host.body.querySelector<HTMLFormElement>("[data-chat-composer-form]")?.requestSubmit(),
      );
    };
    const holdSend = (event: Event) => {
      if (taking === undefined || host.body.querySelector("[data-composer-command-menu]")) {
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      sendWaits = true;
      return true;
    };
    const unsubscribe = bridge.onPointed((thing) => {
      void picks.add(thing).then(taken);
      if (!thing.adds) setPointAgain(false);
    });
    // The keyboard is here while the outline is in another app.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && holdSend(event)) return;
      if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      bridge.pointingCommand?.(event.key === "ArrowUp" ? "grow" : "shrink");
    };
    let typed = false;
    const onInput = (event: Event) => {
      if (!(event.target as Element).closest("[data-lexical-editor]")) return;
      if (!typed && picks.empty && bridge.pointingCommand) {
        bridge.pointingCommand("take");
        taking = setTimeout(taken, TAKE_TIMEOUT_MS);
      }
      typed = true;
    };
    child.addEventListener("keydown", onKeyDown, true);
    child.document.addEventListener("beforeinput", onInput, true);
    child.document.addEventListener("submit", holdSend, true);
    bridge.setPointing(
      true,
      quickChatPrivateApps(privateAppChoices).map((app) => app.bundleId),
    );
    return () => {
      unsubscribe();
      clearTimeout(taking);
      child.removeEventListener("keydown", onKeyDown, true);
      child.document.removeEventListener("beforeinput", onInput, true);
      child.document.removeEventListener("submit", holdSend, true);
      bridge.setPointing?.(false, []);
    };
  }, [host, picks, pointing, privateAppChoices]);

  useEffect(() => {
    if (asked) picks.sent();
  }, [asked, askedAt, picks]);

  const shell = useStore((store) => store.threadShellById?.[threadId]);
  const projectId = useComposerDraftStore(
    (store) => shell?.projectId ?? store.draftThreadsByThreadId[threadId]?.projectId ?? null,
  );
  const projectName = useStore(
    (store) => store.projects.find((project) => project.id === projectId)?.name ?? null,
  );
  const provider = useStore((store) => {
    const summary = store.sidebarThreadSummaryById[threadId];
    return summary ? (summary.session?.provider ?? summary.modelSelection.provider) : null;
  });
  const { t } = useTranslation();
  const name = mate?.name ?? shell?.title ?? t("chat:sections_newThread");
  const accent = mate && mate.kind !== "main" ? mate.mascot.color : null;
  useEffect(() => {
    if (pointing) {
      window.desktopBridge?.miniChat?.setPointingLook?.({
        name,
        color: accent ?? NEUTRAL_ACCENT,
        privateLabel: t("chat:pointedPrivate"),
      });
    }
  }, [accent, name, pointing, t]);

  const { data: serverConfig } = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfig?.keybindings;
  const onSearchKey = useEffectEvent((event: KeyboardEvent) => {
    if (!keybindings || resolveShortcutCommand(event, keybindings) !== "sidebar.search") return;
    event.preventDefault();
    event.stopPropagation();
    toggleSwitcher("chats");
  });
  const toggleSwitcher = (pane: SwitcherPane) => (switcher ? closeSwitcher() : setSwitcher(pane));
  const closeSwitcher = () => {
    setSwitcher(null);
    host?.window.requestAnimationFrame(() =>
      host.body.querySelector<HTMLElement>("[data-lexical-editor]")?.focus(),
    );
  };
  useEffect(() => {
    if (!host) return;
    const child = host.window;
    const onKeyDown = (event: KeyboardEvent) => onSearchKey(event);
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host]);

  const onEmptyKey = useEffectEvent((event: KeyboardEvent) => {
    const steps = event.key === "Tab" && hasMates;
    const opens = event.key === "ArrowDown" && !event.shiftKey;
    if ((!steps && !opens) || event.metaKey || event.ctrlKey || event.altKey || !host) return;
    if (useComposerDraftStore.getState().draftsByThreadId[threadId]?.prompt.trim()) return;
    if (hasOpenDismissibleOverlay(null, host.window.document)) return;
    event.preventDefault();
    event.stopPropagation();
    if (steps) onStep(event.shiftKey ? -1 : 1);
    else setSwitcher("mates");
  });
  const canStep = quick && compact && !switcher;
  useEffect(() => {
    if (!host || !canStep) return;
    const child = host.window;
    const onKeyDown = (event: KeyboardEvent) => onEmptyKey(event);
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host, canStep]);

  useEffect(() => {
    if (!host || !(compact || pointAgain) || switcher) return;
    const child = host.window;
    // Capture phase: the editor can consume Escape before it bubbles. Menus and pickers
    // open inside the window take it first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !shouldCloseQuickChatOnEscape({
          key: event.key,
          modifiers: event.metaKey || event.ctrlKey || event.altKey || event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          overlayOpen: hasOpenDismissibleOverlay(null, child.document),
        })
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (pointAgain) setPointAgain(false);
      else onClosed();
    };
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host, compact, onClosed, pointAgain, switcher]);

  if (!host) return null;
  const mark = <QuickChatMark mate={mate} provider={provider} size={24} />;
  const face = compact ? (
    <Button
      variant="ghost"
      size="icon-sm"
      data-quick-chat-switch=""
      className="size-[30px] rounded-full sm:size-[30px]"
      aria-label={t("chat:quickChatChoose", { name })}
      aria-expanded={switcher !== null}
      onClick={() => toggleSwitcher("mates")}
    >
      <Suspense fallback={null}>{mark}</Suspense>
    </Button>
  ) : undefined;
  const switcherNode = switcher ? (
    <Suspense fallback={null}>
      <MiniChatSwitcher
        key={switcher}
        threadId={threadId}
        startOn={switcher}
        className={
          compact
            ? "z-10 mt-(--mini-chat-gap)"
            : "absolute inset-x-2.5 top-[46px] z-30 mx-auto max-w-[380px]"
        }
        onChoose={(target) => {
          closeSwitcher();
          onChoose(target, quick && !asked);
        }}
        onClose={closeSwitcher}
      />
    </Suspense>
  ) : null;
  return createPortal(
    <PortalContainerProvider container={host.body}>
      <div
        data-mini-chat-frame=""
        className="flex h-screen flex-col overflow-clip text-foreground"
        style={accent ? ({ "--mini-chat-accent": accent } as CSSProperties) : undefined}
      >
        <div
          data-mini-chat=""
          data-mini-chat-compact={compact ? "" : undefined}
          className={cn(
            "relative flex flex-col",
            compact ? "shrink-0" : "min-h-0 flex-1 overflow-hidden",
          )}
          style={
            compact && pillHeight !== null
              ? ({
                  height: pillHeight,
                  "--mini-chat-pill-height": `${pillHeight}px`,
                } as CSSProperties)
              : undefined
          }
        >
          <Suspense fallback={null}>
            {known && !compact ? (
              <MiniChatControls
                threadId={threadId}
                mate={mate}
                name={name}
                provider={provider}
                switching={switcher !== null}
                onSwitch={() => toggleSwitcher("mates")}
                onPoint={canPoint ? () => setPointAgain(true) : null}
                onTuck={
                  window.desktopBridge?.miniChat?.setTucked
                    ? () => void window.desktopBridge?.miniChat?.setTucked?.("tucked").then(setEdge)
                    : null
                }
                onClosed={onClosed}
              />
            ) : null}
          </Suspense>
          {compact ? null : switcherNode}
          <Suspense fallback={null}>
            {known && mate ? (
              <MiniChatMate mate={mate} composerLeading={face} />
            ) : known ? (
              <ChatView
                key={threadId}
                threadId={threadId}
                hideHeader
                surfaceMode="split"
                paneScopeId="notch-island-mini-chat"
                isFocusedPane
                composerLeading={face}
                {...(compact
                  ? {
                      composerPlaceholder: shell
                        ? t("chat:quickChatContinue", { title: shell.title })
                        : projectName
                          ? t("chat:quickChatNewIn", { project: projectName })
                          : t("chat:sections_newThread"),
                    }
                  : {})}
              />
            ) : null}
          </Suspense>
        </div>
        {compact ? switcherNode : null}
      </div>
      {mate && edge ? (
        <Suspense fallback={null}>
          <MiniChatEdge mate={mate} edge={edge} onOpen={untuck} />
        </Suspense>
      ) : null}
    </PortalContainerProvider>,
    host.root,
  );
}
