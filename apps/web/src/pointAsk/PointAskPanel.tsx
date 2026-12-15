// The ask and the reply share one editor. An @mate pick addresses one
// thread directly. The recipient remains visible even with a nonempty draft.
import { POPOVER_ENTER_MOTION_CLASS } from "~/lib/disclosureMotion";
import { PointAskComposer } from "./PointAskComposer";
import type {
  DesktopAppSnapCapture,
  DesktopPointAskSelection,
  Mate,
  MessageId,
} from "@synara/contracts";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useAppSettings } from "~/appSettings";
import { MateFace, mateMood } from "~/components/mates/MateFace";
import { MateBubble } from "~/components/mates/thread/MateBubble";
import { Typing } from "~/components/mates/thread/Typing";
import { useMateThread } from "~/components/mates/thread/useMateThread";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { ArrowUpRightIcon, ImageIcon, MinusIcon, ScreenshotIcon, XIcon } from "~/lib/icons";
import { orderedMates, mateById } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

import { askSynMate, type PointAskDraft } from "./askSynMate";
import {
  cycleMate,
  pointAskSource,
  rowsAnsweringPointAsk,
  type PointAskSource,
} from "./pointAsk.logic";
import "./pointAsk.css";

export type PointAskCaptureState =
  | { readonly status: "empty" }
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly capture: DesktopAppSnapCapture }
  | { readonly status: "failed"; readonly code: string | null };

interface SentAsk {
  readonly question: string;
  readonly messageId: MessageId;
  readonly source: PointAskSource | null;
  readonly lastImageId: string | null;
}

type Translate = ReturnType<typeof useTranslation>["t"];

const PERMISSION_CODES = new Set(["screen-recording-required", "accessibility-required"]);

function SourceIcon({ src }: { readonly src: string | null }) {
  return src ? <img className="point-ask__app-icon" src={src} alt="" aria-hidden /> : null;
}

/** The pointed text in quotes, else the window's title as it is. */
function sourceDetail(source: PointAskSource, t: Translate): string | null {
  if (source.selection === "crop") return t("mates:pointAsk_crop");
  if (source.selection === "lasso") return t("mates:pointAsk_lasso");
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
  if (capture.status === "empty") {
    return <p className="point-ask__source">{t("mates:pointAsk_textOnly")}</p>;
  }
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
  onOpenSynara,
}: {
  readonly mate: Mate;
  readonly sent: SentAsk;
  readonly onOpenSynara: () => void;
}) {
  const { t } = useTranslation();
  // Until the ask's own message reaches the thread, the mate is about to answer it.
  const [arrived, setArrived] = useState(false);
  const thread = useMateThread(mate, !arrived);
  const rows = rowsAnsweringPointAsk(thread.rows, sent.messageId);
  if (rows !== null && !arrived) setArrived(true);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const messages = (rows ?? []).filter((row) => row.kind === "message");
  // The mate's other work (tasks it started, cards) lives in Synara.
  const more = (rows?.length ?? 0) > messages.length;
  const source = sent.source;

  // Follow the newest words.
  useLayoutEffect(() => {
    const element = log.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  });

  return (
    <>
      <div
        className="point-ask__log"
        ref={log}
        aria-live="polite"
        onScroll={(event) => {
          const log = event.currentTarget;
          following.current = log.scrollHeight - log.clientHeight - log.scrollTop < 2;
        }}
      >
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
    </>
  );
}

function SelectionPreview({
  capture,
  onRemove,
  disabled,
}: {
  readonly capture: DesktopAppSnapCapture;
  readonly onRemove: () => void;
  readonly disabled: boolean;
}) {
  const { t } = useTranslation();
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const element = image.current;
    if (!element) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(capture.bytes)], { type: capture.mimeType }),
    );
    element.src = url;
    return () => URL.revokeObjectURL(url);
  }, [capture]);
  return (
    <div className={"point-ask__preview " + POPOVER_ENTER_MOTION_CLASS}>
      <img
        ref={image}
        alt={t(
          capture.pointer?.selection === "crop" ? "mates:pointAsk_crop" : "mates:pointAsk_window",
        )}
      />
      <Button
        variant="secondary"
        size="icon-xs"
        shape="capsule"
        aria-label={t("mates:pointAsk_remove")}
        title={t("mates:pointAsk_remove")}
        disabled={disabled}
        onClick={onRemove}
      >
        <XIcon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

export function PointAskPanel({
  capture: original,
  onSelectImage,
  inputRef,
  onOpenSynara,
  onClose,
  onAsked,
  mode,
  onHide,
  onPeek,
  onShow,
}: {
  readonly capture: PointAskCaptureState;
  readonly onSelectImage: () => Promise<DesktopPointAskSelection>;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onOpenSynara: (mate: Mate) => void;
  readonly onClose: () => void;
  readonly onAsked: () => void;
  readonly mode: "open" | "tucking" | "hidden" | "peek";
  readonly onHide: () => void;
  readonly onPeek: () => void;
  readonly onShow: () => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const ready = useMatesStore((store) => store.status === "ready");
  const mates = useMatesStore((store) => store.data.mates);
  const [recipientId, setRecipientId] = useState(settings.pointAskMateId);
  const [sent, setSent] = useState<SentAsk | null>(null);
  const [replacement, setReplacement] = useState<PointAskCaptureState | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const selectionFailed =
    replacement?.status === "failed" && !PERMISSION_CODES.has(replacement.code ?? "");
  const capture: PointAskCaptureState = selectionFailed
    ? { status: "empty" }
    : (replacement ?? original);
  const pendingImage =
    capture.status === "ready" && capture.capture.id !== sent?.lastImageId ? capture.capture : null;
  const selectImage = async () => {
    setBusy(true);
    try {
      const result = await onSelectImage();
      if (result.type === "cancelled") return;
      if (result.type === "selected") {
        setReplacement({ status: "ready", capture: result.capture });
        setPreview(true);
      } else {
        setReplacement({ status: "failed", code: result.code });
      }
    } catch {
      setReplacement({ status: "failed", code: null });
    } finally {
      setBusy(false);
    }
  };
  const main = orderedMates(mates).main;
  // Never silently forward a screenshot to a different mate if this one disappears.
  const mate = recipientId === null ? main : mateById({ mates }, recipientId);
  const name =
    mate?.name ?? (recipientId ? t("mates:pointAsk_missing") : t("mates:pointAsk_defaultName"));
  const ask = async (draft: PointAskDraft) => {
    if (!mate || !ready || busy) return false;
    setBusy(true);
    try {
      const messageId = await askSynMate({ ...draft, mate, settings, capture: pendingImage });
      if (!messageId) return false;
      if (!sent) {
        setSent({
          question: draft.question.trim(),
          messageId,
          source: pendingImage ? pointAskSource(pendingImage) : null,
          lastImageId: pendingImage?.id ?? null,
        });
        onAsked();
      } else if (pendingImage) {
        setSent({ ...sent, lastImageId: pendingImage.id });
      }
      setPreview(false);
      if (replacement?.status === "failed") setReplacement({ status: "empty" });
      return true;
    } finally {
      setBusy(false);
    }
  };

  const editorMate = mate ?? main;
  return (
    <>
      {mode !== "open" ? (
        <button
          type="button"
          className="point-ask__handle"
          aria-label={t("mates:pointAsk_show", { name })}
          onMouseEnter={onPeek}
          onClick={onShow}
        >
          {/* The screen edge melts out around the face, drawn for the left edge. */}
          <svg className="point-ask__cradle" viewBox="0 0 52 104" aria-hidden="true">
            <path d="M0 6C0 20 39 22 39 52S0 84 0 98Z" />
          </svg>
          <span className="point-ask__face">
            <MateFace mate={mate} size={44} mood={mateMood(mate?.status)} />
          </span>
          <span className="point-ask__ask" aria-hidden="true">
            {t("mates:pointAsk_ask", { name })}
          </span>
        </button>
      ) : null}
      <div
        className={"point-ask__card " + POPOVER_ENTER_MOTION_CLASS}
        hidden={mode === "hidden" || mode === "peek"}
        inert={mode === "tucking"}
      >
        <header className="point-ask__head drag-region">
          {sent ? (
            <>
              <MateFace mate={mate} size="pill" mood={mateMood(mate?.status)} />
              <span className="point-ask__name">{name}</span>
            </>
          ) : (
            <SourceLine capture={capture} mateName={name} />
          )}
          {sent && mate ? (
            <Button
              variant="ghost"
              size="icon-xs"
              shape="capsule"
              aria-label={t("mates:pointAsk_openInSynara")}
              title={t("mates:pointAsk_openInSynara")}
              onClick={() => onOpenSynara(mate)}
            >
              <ArrowUpRightIcon aria-hidden className="size-4" />
            </Button>
          ) : null}
          {pendingImage ? (
            <Button
              variant="ghost"
              size="icon-xs"
              shape="capsule"
              aria-label={t("mates:pointAsk_preview")}
              title={t("mates:pointAsk_preview")}
              aria-expanded={preview}
              onClick={() => setPreview(!preview)}
            >
              <ImageIcon aria-hidden className="size-4" />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-xs"
            shape="capsule"
            aria-label={t("mates:pointAsk_select")}
            title={t("mates:pointAsk_select")}
            disabled={busy || capture.status === "pending"}
            onClick={() => void selectImage()}
          >
            <ScreenshotIcon aria-hidden className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            shape="capsule"
            aria-label={t("mates:pointAsk_hide")}
            title={t("mates:pointAsk_hide")}
            onClick={onHide}
          >
            <MinusIcon aria-hidden className="size-4" />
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
        {sent && replacement?.status === "failed" && !selectionFailed ? (
          <SourceLine capture={capture} mateName={name} />
        ) : null}
        {sent && mate ? (
          <Conversation mate={mate} sent={sent} onOpenSynara={() => onOpenSynara(mate)} />
        ) : null}
        {selectionFailed ? (
          <p role="alert" className="point-ask__source">
            {t("mates:pointAsk_selectionFailed")}
          </p>
        ) : null}
        {pendingImage && preview ? (
          <SelectionPreview
            capture={pendingImage}
            disabled={busy}
            onRemove={() => {
              setReplacement({ status: "empty" });
              setPreview(false);
              inputRef.current?.focus();
            }}
          />
        ) : null}
        {editorMate ? (
          <PointAskComposer
            mate={editorMate}
            leading={
              sent || !mate ? null : (
                <>
                  <MateFace mate={mate} size="pill" mood={mateMood(mate.status)} />
                  {mate.kind !== "main" ? (
                    <span className="point-ask__recipient" title={name}>
                      @{name}
                    </span>
                  ) : null}
                </>
              )
            }
            inputRef={inputRef}
            placeholder={
              !mate
                ? name
                : sent
                  ? t("mates:pointAsk_replyPlaceholder", { name })
                  : mate.kind === "main"
                    ? t("mates:pointAsk_placeholder", { name })
                    : t("mates:pointAsk_addressedPlaceholder")
            }
            holdSend={busy || !ready || !mate || capture.status === "pending"}
            onAsk={ask}
            onCycleMate={
              sent
                ? undefined
                : (direction) => {
                    const next = cycleMate(mates, recipientId, direction);
                    if (next) setRecipientId(next.kind === "main" ? null : next.id);
                  }
            }
            onSelectMate={(next) => {
              if (next.id !== mate?.id) {
                setRecipientId(next.id);
                setSent(null);
              }
            }}
          />
        ) : (
          <p className="point-ask__source">{t("mates:pointAsk_unavailable", { name })}</p>
        )}
      </div>
    </>
  );
}
