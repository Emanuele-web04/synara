import type { DesktopScreenEdge, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { quickChatPrivateApps } from "@synara/shared/quickChatPrivateApps";

import { APP_DISPLAY_NAME } from "../branding";
import ChatView from "../components/ChatView";
import { Button } from "../components/ui/button";
import { IconButton } from "../components/ui/icon-button";
import { PortalContainerProvider } from "../components/ui/portalContainer";
import { useAppSettings } from "../appSettings";
import { useTranslation } from "../i18n";
import { resolveShortcutCommand } from "../keybindings";
import { hasOpenDismissibleOverlay } from "../lib/editableEventTarget";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";
import { ChevronDownIcon } from "../lib/icons";
import { cn } from "../lib/utils";
import { useComposerDraftStore } from "../composerDraftStore";
import { mateByThreadId } from "../mates/matesState.logic";
import { useMatesStore } from "../mates/matesStore";
import { useStore } from "../store";
import { retainThreadDetailSubscription } from "../threadDetailSubscriptionRetention";
import { arriveFromEdge, leaveCard, leaveForEdge, MINI_CHAT_PRESS_CLASS } from "./miniChatMotion";
import MiniChatControls from "./MiniChatControls";
import MiniChatEdge from "./MiniChatEdge";
import MiniChatMate from "./MiniChatMate";
import MiniChatSwitcher, { QuickChatMark, type SwitcherPane } from "./MiniChatSwitcher";
import { acquireMiniChatWindow, type MiniChatWindowHost } from "./miniChatWindow";
import type { QuickChatPicks } from "./quickChatPicks";
import type { QuickChatTarget } from "./quickChatTargets";
import { useMiniChatShape } from "./useMiniChatShape";
import { shouldCloseQuickChatOnEscape } from "./quickDraft";

/** The outline and the name at the pointer, when nobody with a color is asked. */
const NEUTRAL_ACCENT = "#8d8d96";

const TAKE_TIMEOUT_MS = 1_500;

export interface MiniChatRequest {
  readonly threadId: ThreadId;
  /** Opened by the quick chat shortcut: it starts as one line, for a new chat or for a mate. */
  readonly quick: boolean;
  /** Chosen from an open chat: it opens too, instead of starting as one line. */
  readonly open: boolean;
  readonly picks: QuickChatPicks;
}

export interface QuickChatChoice {
  /** Nothing was asked yet, so what was typed and pointed at goes along. */
  readonly carry: boolean;
  readonly open: boolean;
}

export function MiniChat({
  request,
  onStep,
  onChoose,
  onClosed,
}: {
  request: MiniChatRequest;
  onStep: (direction: 1 | -1) => void;
  onChoose: (target: QuickChatTarget, choice: QuickChatChoice) => void;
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
  // What the user chose, until the next message or chat.
  const [choice, setChoice] = useState({ request, askedAt, open: null as boolean | null });
  const chosen = choice.request === request && choice.askedAt === askedAt ? choice.open : null;
  const wantsOpen = chosen ?? (request.open || (quick ? asked : started));
  const byKeyboardRef = useRef(false);
  const { drawnLine, lineHeight } = useMiniChatShape({
    host,
    line: known ? !wantsOpen : null,
    instantRef: byKeyboardRef,
  });
  const compact = known && drawnLine;
  const setOpen = (open: boolean, byKeyboard = false) => {
    byKeyboardRef.current = byKeyboard;
    setChoice({ request, askedAt, open });
  };
  const [switcher, setSwitcher] = useState<SwitcherPane | null>(null);
  const [switcherIsInstant, setSwitcherIsInstant] = useState(false);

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

  // Asked for again, or for another chat, while it is already open: come forward.
  const untuck = useCallback(() => {
    setEdge(null);
    void window.desktopBridge?.miniChat?.setTucked?.("open");
    if (host) arriveFromEdge(host.body);
  }, [host]);
  const tuck = async () => {
    if (!host) return;
    const back = await leaveForEdge(host.body);
    setEdge((await window.desktopBridge?.miniChat?.setTucked?.("tucked")) ?? null);
    back();
  };
  const comeForward = useEffectEvent(() => {
    setSwitcher(null);
    if (edge) untuck();
    host?.window.focus();
  });
  useEffect(() => comeForward(), [host, request]);

  const { settings } = useAppSettings();
  const [pointAgain, setPointAgain] = useState(false);
  const canPoint =
    settings.quickChatPointing && window.desktopBridge?.miniChat?.setPointing !== undefined;
  const pointing =
    canPoint && edge === null && ((quick && known && !asked && !wantsOpen) || pointAgain);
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
    const opens = event.key === "ArrowDown";
    if (
      (opens || event.key === "ArrowUp") &&
      event.metaKey &&
      !(event.shiftKey || event.altKey || event.ctrlKey) &&
      opens === compact &&
      !switcher &&
      !useComposerDraftStore.getState().draftsByThreadId[threadId]?.prompt.trim()
    ) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(opens, true);
      return;
    }
    if (!keybindings || resolveShortcutCommand(event, keybindings) !== "sidebar.search") return;
    event.preventDefault();
    event.stopPropagation();
    toggleSwitcher("chats", true);
  });
  const toggleSwitcher = (pane: SwitcherPane, byKeyboard = false) => {
    if (switcher) return closeSwitcher();
    setSwitcherIsInstant(byKeyboard);
    setSwitcher(pane);
  };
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
    else toggleSwitcher("mates", true);
  });
  const canStep = quick && compact && !switcher;
  useEffect(() => {
    if (!host || !canStep) return;
    const child = host.window;
    const onKeyDown = (event: KeyboardEvent) => onEmptyKey(event);
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host, canStep]);

  // Opened only to look: Escape goes back to the line before it closes anything.
  const peeks = chosen === true && !asked;
  const foldAway = useEffectEvent(() => setOpen(false, true));
  useEffect(() => {
    if (!host || !(compact || pointAgain || peeks) || switcher) return;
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
      else if (peeks) foldAway();
      else onClosed();
    };
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host, compact, onClosed, peeks, pointAgain, switcher]);

  if (!host) return null;
  const quickComposer = compact
    ? {
        leading: (
          <Button
            variant="ghost"
            size="icon-sm"
            data-quick-chat-switch=""
            className={cn("size-[30px] rounded-full sm:size-[30px]", MINI_CHAT_PRESS_CLASS)}
            aria-label={t("chat:quickChatChoose", { name })}
            aria-expanded={switcher !== null}
            onClick={() => toggleSwitcher("mates")}
          >
            <QuickChatMark mate={mate} provider={provider} size={24} />
          </Button>
        ),
        trailing: (
          <IconButton
            size="icon-xs"
            variant="ghost"
            className={cn(
              "size-7 rounded-full text-muted-foreground sm:size-7",
              MINI_CHAT_PRESS_CLASS,
            )}
            label={t("chat:quickChatOpen")}
            title={t("chat:quickChatOpenHint")}
            onClick={() => setOpen(true)}
          >
            <ChevronDownIcon className="size-3.5" />
          </IconButton>
        ),
      }
    : undefined;
  const switcherNode = (
    <MiniChatSwitcher
      threadId={threadId}
      pane={switcher}
      instant={switcherIsInstant}
      hangs={compact}
      onChoose={(target) => {
        closeSwitcher();
        onChoose(target, { carry: quick && !asked, open: !compact });
      }}
      onClose={closeSwitcher}
    />
  );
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
          className={cn("relative", compact ? "shrink-0" : "min-h-0 flex-1 overflow-hidden")}
          style={
            compact && lineHeight !== null
              ? ({
                  height: lineHeight,
                  "--mini-chat-line-height": `${lineHeight}px`,
                } as CSSProperties)
              : undefined
          }
        >
          {known ? (
            <MiniChatControls
              threadId={threadId}
              mate={mate}
              name={name}
              provider={provider}
              switching={switcher !== null}
              onSwitch={() => toggleSwitcher("mates")}
              onPoint={canPoint ? () => setPointAgain(true) : null}
              onFold={() => setOpen(false)}
              onTuck={window.desktopBridge?.miniChat?.setTucked ? tuck : null}
              onClosed={() => void leaveCard(host.body).then(onClosed)}
            />
          ) : null}
          {compact ? null : switcherNode}
          <div data-mini-chat-body="" className="absolute inset-x-0 top-0 flex h-full flex-col">
            {known && mate ? (
              <MiniChatMate mate={mate} quickComposer={quickComposer} />
            ) : known ? (
              <ChatView
                key={threadId}
                threadId={threadId}
                hideHeader
                surfaceMode="split"
                paneScopeId="notch-island-mini-chat"
                isFocusedPane
                quickComposer={quickComposer}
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
          </div>
        </div>
        {compact ? switcherNode : null}
      </div>
      {mate && edge ? <MiniChatEdge mate={mate} edge={edge} onOpen={untuck} /> : null}
    </PortalContainerProvider>,
    host.root,
  );
}
