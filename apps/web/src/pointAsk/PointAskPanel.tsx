// FILE: PointAskPanel.tsx
// Purpose: The Point and ask panel, drawn by the pointer in its own window (PointAskCoordinator
//          portals it there). First a one-line ask bar under what the pointer is on; once asked,
//          a small SynMate chat: the question with where it was asked, SynMate's replies in its
//          own bubbles, its typing row and step words, and a line to reply on. Everything else
//          SynMate does (tasks, cards) stays in Synara, one click away.
//          No tooltips, menus or popovers here: those portal into the main window's document.
// Layer: SynMate surface (desktop, macOS)
// Exports: PointAskPanel, PointAskCaptureState

import type { DesktopAppSnapCapture, Mate, MessageId } from "@synara/contracts";
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import { COMPOSER_ACTION_CIRCLE_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { MateFace, mateMood } from "~/components/mates/MateFace";
import { MateBubble } from "~/components/mates/thread/MateBubble";
import { Typing } from "~/components/mates/thread/Typing";
import { useMateThread } from "~/components/mates/thread/useMateThread";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { ArrowUpRightIcon, ComposerSendArrowIcon, XIcon } from "~/lib/icons";
import { orderedMates } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

import { askSynMate } from "./askSynMate";
import { pointAskSource, rowsAnsweringPointAsk, type PointAskSource } from "./pointAsk.logic";
import "./pointAsk.css";

export type PointAskCaptureState =
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly capture: DesktopAppSnapCapture }
  | { readonly status: "failed"; readonly code: string | null };

interface SentAsk {
  readonly question: string;
  readonly messageId: MessageId;
}

type Translate = ReturnType<typeof useTranslation>["t"];

const PERMISSION_CODES = new Set(["screen-recording-required", "accessibility-required"]);

function SourceIcon({ src }: { readonly src: string | null }) {
  return src ? <img className="point-ask__app-icon" src={src} alt="" aria-hidden /> : null;
}

/** The pointed text in quotes, else the window's title as it is. */
function sourceDetail(source: PointAskSource, t: Translate): string | null {
  return source.pointed ? t("mates:pointAsk_quoted", { text: source.pointed }) : source.windowTitle;
}

/** Where the question comes from: the app and what the pointer is on, or why it is unknown. */
function SourceLine({
  capture,
  mateName,
}: {
  readonly capture: PointAskCaptureState;
  readonly mateName: string;
}) {
  const { t } = useTranslation();
  if (capture.status === "pending") {
    return (
      <p className="point-ask__source" data-state="pending">
        <span className="shimmer">{t("mates:pointAsk_looking")}</span>
      </p>
    );
  }
  if (capture.status === "failed") {
    const permission = capture.code !== null && PERMISSION_CODES.has(capture.code);
    return (
      <p className="point-ask__source" data-state="failed">
        <span className="truncate">
          {permission
            ? t("mates:pointAsk_needsScreenAccess", { name: mateName })
            : t("mates:pointAsk_noScreen", { name: mateName })}
        </span>
        {permission ? (
          <button
            type="button"
            className="point-ask__link"
            onClick={() =>
              void window.desktopBridge?.appSnap.openPermissionSettings("screen-recording")
            }
          >
            {t("mates:pointAsk_allow")}
          </button>
        ) : null}
      </p>
    );
  }
  const source = pointAskSource(capture.capture);
  const detail = sourceDetail(source, t);
  return (
    <p className="point-ask__source" data-state="ready">
      <SourceIcon src={source.appIconDataUrl} />
      {source.appName ? <span className="point-ask__app">{source.appName}</span> : null}
      {detail ? <span className="point-ask__detail">{detail}</span> : null}
    </p>
  );
}

function AskLine({
  placeholder,
  disabled,
  holdSend = false,
  leading,
  onAsk,
  inputRef,
}: {
  readonly placeholder: string;
  readonly disabled: boolean;
  /** Typing goes on, sending waits (the screenshot is still being taken). */
  readonly holdSend?: boolean;
  readonly leading?: ReactNode;
  /** Resolves false when the question did not go; the words stay to try again. */
  readonly onAsk: (question: string) => Promise<boolean>;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const canSend = !disabled && !holdSend && !sending && question.trim().length > 0;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    setSending(true);
    setFailed(false);
    const sent = await onAsk(question).catch(() => false);
    setSending(false);
    if (sent) setQuestion("");
    else setFailed(true);
  };
  return (
    <>
      {failed ? (
        <p className="point-ask__source" data-state="failed" role="alert">
          {t("mates:pointAsk_sendFailed")}
        </p>
      ) : null}
      <form className="point-ask__line" onSubmit={submit}>
        {leading}
        <input
          ref={inputRef}
          className="point-ask__input"
          value={question}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled}
          onChange={(event) => setQuestion(event.target.value)}
          autoComplete="off"
          spellCheck
        />
        {/* The composer's own send button. */}
        <Button
          type="submit"
          variant="prominent"
          size="icon-xs"
          className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
          aria-label={t("mates:pointAsk_send")}
          disabled={!canSend}
        >
          <ComposerSendArrowIcon aria-hidden className="size-5 shrink-0 translate-y-px" />
        </Button>
      </form>
    </>
  );
}

function UserAsk({
  text,
  source,
}: {
  readonly text: string;
  readonly source: PointAskSource | null;
}) {
  const { t } = useTranslation();
  const where = source ? (sourceDetail(source, t) ?? source.appName) : null;
  return (
    <div className="point-ask__row point-ask__row--user">
      <div className="bubble bubble--user">{text}</div>
      {source && where ? (
        <p className="point-ask__where">
          <SourceIcon src={source.appIconDataUrl} />
          <span className="truncate">{where}</span>
        </p>
      ) : null}
    </div>
  );
}

function Conversation({
  mate,
  sent,
  capture,
  inputRef,
  onAsk,
  onOpenSynara,
  onClose,
}: {
  readonly mate: Mate;
  readonly sent: SentAsk;
  readonly capture: PointAskCaptureState;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly onAsk: (question: string) => Promise<boolean>;
  readonly onOpenSynara: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  // Until the ask's own message reaches the thread, SynMate is about to answer it.
  const [arrived, setArrived] = useState(false);
  const thread = useMateThread(mate, !arrived);
  const rows = rowsAnsweringPointAsk(thread.rows, sent.messageId);
  if (rows !== null && !arrived) setArrived(true);
  const log = useRef<HTMLDivElement>(null);
  const messages = (rows ?? []).filter((row) => row.kind === "message");
  // SynMate's other work (tasks it started, cards) lives in Synara.
  const more = (rows?.length ?? 0) > messages.length;
  const source = capture.status === "ready" ? pointAskSource(capture.capture) : null;

  // Follow the newest words.
  useLayoutEffect(() => {
    const element = log.current;
    if (element) element.scrollTop = element.scrollHeight;
  });

  return (
    <>
      <header className="point-ask__head">
        <MateFace
          mate={mate}
          size="pill"
          mood={thread.answering ? "working" : mateMood(mate.status)}
        />
        <span className="point-ask__name">{mate.name}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          shape="capsule"
          aria-label={t("mates:pointAsk_openInSynara")}
          title={t("mates:pointAsk_openInSynara")}
          onClick={onOpenSynara}
        >
          <ArrowUpRightIcon aria-hidden className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          shape="capsule"
          aria-label={t("mates:pointAsk_close")}
          title={t("mates:pointAsk_close")}
          onClick={onClose}
        >
          <XIcon aria-hidden className="size-4" />
        </Button>
      </header>
      <div className="point-ask__log" ref={log} aria-live="polite">
        {rows === null ? <UserAsk text={sent.question} source={source} /> : null}
        {messages.map((row) => {
          const first = row.message.id === sent.messageId;
          return row.message.role === "user" ? (
            <UserAsk
              key={row.key}
              text={first ? sent.question : row.message.text}
              source={first ? source : null}
            />
          ) : (
            <div key={row.key} className="point-ask__row">
              <div className="mate mate--reply">
                <MateBubble text={row.message.text} threadId={mate.threadId} />
              </div>
            </div>
          );
        })}
        {thread.answering ? (
          <Typing
            mate={mate}
            step={thread.step}
            activity={thread.activity}
            continuing={thread.continuing}
          />
        ) : null}
        {more ? (
          <button type="button" className="point-ask__link point-ask__more" onClick={onOpenSynara}>
            {t("mates:pointAsk_more", { name: mate.name })}
          </button>
        ) : null}
      </div>
      <AskLine
        placeholder={t("mates:pointAsk_replyPlaceholder", { name: mate.name })}
        disabled={false}
        onAsk={onAsk}
        inputRef={inputRef}
      />
    </>
  );
}

export function PointAskPanel({
  capture,
  inputRef,
  onOpenSynara,
  onClose,
  onAsked,
}: {
  readonly capture: PointAskCaptureState;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly onOpenSynara: () => void;
  readonly onClose: () => void;
  /** The first question went: the panel now stays until it is closed. */
  readonly onAsked: () => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const ready = useMatesStore((store) => store.status === "ready");
  const mate = useMatesStore((store) => orderedMates(store.data.mates).main);
  const [sent, setSent] = useState<SentAsk | null>(null);
  const name = mate?.name ?? t("mates:pointAsk_defaultName");

  const ask = async (question: string): Promise<boolean> => {
    if (!mate) return false;
    // Follow-ups are about the same spot; only the first question carries the screenshot.
    const messageId = await askSynMate({
      mate,
      question,
      capture: sent === null && capture.status === "ready" ? capture.capture : null,
      settings,
    });
    if (messageId === null) return false;
    if (sent === null) {
      setSent({ question: question.trim(), messageId });
      onAsked();
    }
    return true;
  };

  if (sent && mate) {
    return (
      <Conversation
        mate={mate}
        sent={sent}
        capture={capture}
        inputRef={inputRef}
        onAsk={ask}
        onOpenSynara={onOpenSynara}
        onClose={onClose}
      />
    );
  }
  const available = ready && mate !== null;
  return (
    <>
      <SourceLine capture={capture} mateName={name} />
      <AskLine
        placeholder={
          available
            ? t("mates:pointAsk_placeholder", { name })
            : t("mates:pointAsk_unavailable", { name })
        }
        disabled={!available}
        holdSend={capture.status === "pending"}
        leading={
          <MateFace mate={mate} size="pill" mood={mate ? mateMood(mate.status) : undefined} />
        }
        onAsk={ask}
        inputRef={inputRef}
      />
    </>
  );
}
