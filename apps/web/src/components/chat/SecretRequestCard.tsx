import { SECRET_CHECK_TARGETS, SECRET_VALUE_MAX_LENGTH, ThreadId } from "@synara/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { isLoopbackHostname } from "~/components/Sidebar.logic";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon } from "~/components/ui/input-group";
import { LiveStatusSpinner } from "~/components/ui/spinner";
import { useTranslation } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import {
  ExternalLinkIcon,
  EyeIcon,
  GitHubIcon,
  HiddenIcon,
  Key01Icon,
  LockIcon,
} from "~/lib/icons";
import { openExternalLink } from "~/lib/linkChips";
import { parseGitHubItemUrl } from "~/lib/linkContextMenu";
import { settleAttempt } from "~/lib/settle";
import { ensureNativeApi } from "~/nativeApi";
import type { WorkLogSecretRequest } from "~/workLog";
import { rawSocketUrl } from "~/wsTransport";

const ACTION_TEXT = {
  share24h: {
    purpose: "chat:secretRequestAccess",
    submit: "chat:secretRequestShare",
    saved: "chat:secretRequestShared",
  },
  authorize: {
    purpose: "chat:secretCheckPurpose",
    submit: "chat:secretCheckOnce",
    saved: "chat:secretCheckAuthorized",
  },
  save: {
    purpose: "chat:issueCredentialPurpose",
    submit: "chat:issueCredentialRead",
    saved: "chat:issueCredentialSaved",
  },
} as const;

const STATUS_TEXT = {
  declined: "chat:declined",
  cancelled: "chat:secretRequestClosed",
  timed_out: "chat:secretRequestExpired",
} as const;

function canAnswerLocally(): boolean {
  const context = readExecutionContext();
  if (
    context?.remote !== null ||
    context.remoteHostId ||
    context.controller.environmentId !== context.execution.environmentId
  ) {
    return false;
  }

  // A browser can connect directly to a controller on another computer.
  try {
    const url = new URL(rawSocketUrl(null));
    return (
      (url.protocol === "ws:" || url.protocol === "wss:") &&
      isLoopbackHostname(url.hostname) &&
      !url.pathname.startsWith("/ws/remote/")
    );
  } catch {
    return false;
  }
}

export function SecretRequestCard({
  request,
  threadId,
}: {
  request: WorkLogSecretRequest;
  threadId: string | null | undefined;
}) {
  const { t } = useTranslation();
  const { url, requestId, status, label, reason, delivery } = request;
  const share = delivery === "temporary_file" && url === undefined && request.target === undefined;
  const check =
    delivery === "secretRef" &&
    url === undefined &&
    typeof request.target === "string" &&
    Object.hasOwn(SECRET_CHECK_TARGETS, request.target)
      ? SECRET_CHECK_TARGETS[request.target]
      : null;
  const issue = parseGitHubItemUrl(url);
  const target =
    delivery === undefined &&
    request.target === undefined &&
    issue?.kind === "issue" &&
    Number.isSafeInteger(issue.number) &&
    issue.number > 0 &&
    url === `https://github.com/${issue.repository}/issues/${issue.number}`
      ? `${issue.repository}#${issue.number}`
      : null;
  const local = status === undefined && canAnswerLocally();
  const type = share ? "share24h" : check ? "authorize" : target ? "save" : null;
  const title = check
    ? t("chat:secretCheckTitle", { name: check.name })
    : t(target ? "chat:issueCredentialTitle" : "chat:secretRequestTitle");

  return (
    <section
      className="my-1 w-full max-w-xl min-w-0 rounded-2xl border border-border bg-[var(--color-background-elevated-primary)] p-3.5 text-ui text-foreground [overflow-wrap:anywhere]"
      aria-label={title}
    >
      <div className="flex items-center gap-2 font-medium">
        {share || check ? (
          <>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-secondary">
              {check ? (
                <LockIcon className="size-4" aria-hidden />
              ) : (
                <Key01Icon className="size-4" aria-hidden />
              )}
            </span>
            <div className="min-w-0">
              <bdi className="font-semibold">{check ? title : label}</bdi>
              {check ? (
                <code dir="ltr" className="block text-ui-sm font-normal text-muted-foreground">
                  {check.url}
                </code>
              ) : (
                !status && (
                  <p dir="auto" className="text-ui-sm font-normal text-muted-foreground">
                    {reason}
                  </p>
                )
              )}
            </div>
          </>
        ) : target && url ? (
          <>
            <GitHubIcon className="size-4 shrink-0" aria-hidden />
            <Button
              type="button"
              variant="link"
              size="chip"
              className="min-w-0 shrink p-0 text-left whitespace-normal text-foreground"
              aria-label={t("chat:issueCredentialOpen", { target })}
              onClick={() => openExternalLink(url)}
            >
              <span className="min-w-0">{target}</span>
              <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </Button>
          </>
        ) : (
          title
        )}
      </div>
      {local && threadId && type ? (
        <SecretForm
          key={JSON.stringify([threadId, request])}
          threadId={threadId}
          requestId={requestId}
          type={type}
        />
      ) : (
        <p role="status" className="mt-2 text-ui-sm text-muted-foreground">
          {t(
            !type || !threadId
              ? "chat:secretRequestUnavailable"
              : status === "saved"
                ? ACTION_TEXT[type].saved
                : status
                  ? STATUS_TEXT[status]
                  : "chat:secretRequestLocal",
          )}
        </p>
      )}
    </section>
  );
}

function SecretForm({
  threadId,
  requestId,
  type,
}: {
  threadId: string;
  requestId: string;
  type: keyof typeof ACTION_TEXT;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const share = type === "share24h";
  const issue = type === "save";
  const text = ACTION_TEXT[type];
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pending, setPending] = useState<"save" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    const input = field.current;
    const hide = () => setRevealed(false);
    const clear = () => {
      hide();
      if (input) input.value = "";
      setFilled(false);
    };
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", clear);
      if (input) input.value = "";
    };
  }, []);

  const submit = async (action: "save" | "decline") => {
    const input = field.current;
    if (!input || pending) return;
    const secret = action === "decline" ? "" : share ? input.value : input.value.trim();
    if (action === "save" && !secret) return;
    input.value = "";
    setFilled(false);
    setRevealed(false);
    if (!canAnswerLocally()) {
      setResult("chat:secretRequestLocal");
      return;
    }
    if (secret.length > SECRET_VALUE_MAX_LENGTH) {
      setError("chat:secretRequestTooLong");
      return;
    }
    if (
      action === "save" &&
      issue &&
      !/^(?:github_pat_[A-Za-z0-9_]+|ghp_[A-Za-z0-9]+)$/.test(secret)
    ) {
      setError("chat:issueCredentialInvalid");
      return;
    }
    setPending(action);
    setError(null);
    await settleAttempt(
      async () => {
        await ensureNativeApi().secretRequest.answer({
          threadId: ThreadId.makeUnsafe(threadId),
          requestId,
          answer: action === "save" ? { type, secret } : { type: "decline" },
        });
        setResult(action === "decline" ? STATUS_TEXT.declined : text.saved);
      },
      (cause) => {
        if (cause instanceof Error && cause.message.includes("no longer waiting")) {
          setResult(STATUS_TEXT.cancelled);
        } else {
          setError("chat:secretRequestFailed");
        }
      },
      () => setPending(null),
    );
  };

  if (result) {
    return (
      <p role="status" className="mt-2 text-ui-sm text-muted-foreground">
        {t(result)}
      </p>
    );
  }

  return (
    <form
      className="mt-2 space-y-3"
      autoComplete="off"
      aria-busy={pending !== null}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <p id={descriptionId} className="text-ui-sm text-muted-foreground">
        {t(text.purpose)}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <InputGroup
          className="min-w-0 flex-[1_1_13rem]"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setRevealed(false);
          }}
        >
          <Input
            unstyled
            nativeInput
            ref={field}
            type={revealed ? "text" : "password"}
            onChange={(event) => {
              const hasValue = (share ? event.target.value : event.target.value.trim()).length > 0;
              if (!hasValue) setRevealed(false);
              setFilled(hasValue);
              setError(null);
            }}
            onPaste={(event) => {
              if (/[\r\n]/.test(event.clipboardData.getData("text/plain"))) {
                event.preventDefault();
                event.currentTarget.value = "";
                setFilled(false);
                setRevealed(false);
                setError("chat:secretRequestSingleLine");
              }
            }}
            placeholder={t(
              issue ? "chat:issueCredentialPlaceholder" : "chat:secretRequestPlaceholder",
            )}
            aria-label={t(issue ? "chat:issueCredentialToken" : "chat:secretRequestPlaceholder")}
            aria-describedby={descriptionId}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore="true"
            disabled={pending !== null}
          />
          <InputGroupAddon align="inline-end">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t(revealed ? "chat:secretRequestHide" : "chat:secretRequestShow")}
              disabled={!filled || pending !== null}
              onClick={() => setRevealed((current) => !current)}
            >
              {revealed ? (
                <HiddenIcon className="size-4" aria-hidden />
              ) : (
                <EyeIcon className="size-4" aria-hidden />
              )}
            </Button>
          </InputGroupAddon>
        </InputGroup>
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={() => void submit("decline")}
          >
            {pending === "decline" ? <LiveStatusSpinner className="size-3.5" /> : null}
            {t("chat:approvalActions_decline")}
          </Button>
          <Button
            type="button"
            onClick={() => void submit("save")}
            size="sm"
            disabled={pending !== null || !filled}
          >
            {pending === "save" ? <LiveStatusSpinner className="size-3.5" /> : null}
            {t(text.submit)}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}
