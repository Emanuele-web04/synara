import { type ApprovalRequestId, type ProviderApprovalDecision } from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { type KeyboardEvent, useRef } from "react";
import { type PendingApproval } from "../../session-logic";
import { cn } from "~/lib/utils";
import { ComposerChoiceRow, type ComposerChoiceTone } from "./ComposerChoiceRow";
import { COMPOSER_INPUT_SURFACE_CLASS_NAME } from "./composerPickerStyles";
import { useTranslation } from "~/i18n";

interface ComposerPendingApprovalPanelProps {
  approval: PendingApproval;
  pendingCount: number;
  isResponding: boolean;
  onRespond: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
    lifecycleGeneration?: string,
    requestKind?: PendingApproval["requestKind"],
  ) => Promise<void>;
  ruleAction?: {
    readonly label: string;
    readonly description: string;
    readonly onSelect: () => Promise<void>;
  } | null;
}

export type ParsedApproval = {
  tool: string | null;
  fileName: string | null;
  fileDir: string | null;
  command: string | null;
  fallback: string | null;
};

export type ApprovalAction = {
  decision: ProviderApprovalDecision;
  labelKey: string;
  descriptionKey: string;
  tone: ComposerChoiceTone;
};

const APPROVAL_ACTIONS: ReadonlyArray<ApprovalAction> = [
  {
    decision: "accept",
    labelKey: "chat:approvalActions_approveOnce",
    descriptionKey: "chat:approvalActions_approveOnceDesc",
    tone: "primary",
  },
  {
    decision: "acceptForSession",
    labelKey: "chat:approvalActions_alwaysAllow",
    descriptionKey: "chat:approvalActions_alwaysAllowDesc",
    tone: "neutral",
  },
  {
    decision: "decline",
    labelKey: "chat:approvalActions_decline",
    descriptionKey: "chat:approvalActions_declineDesc",
    tone: "destructive",
  },
  {
    decision: "cancel",
    labelKey: "chat:approvalActions_cancelTurn",
    descriptionKey: "chat:approvalActions_cancelTurnDesc",
    tone: "neutral",
  },
];

const WITHOUT_SESSION_APPROVAL = APPROVAL_ACTIONS.filter(
  (action) => action.decision !== "acceptForSession",
);

const COMPUTER_SCOPES: Record<
  NonNullable<PendingApproval["approvalScope"]>,
  { readonly promptKey: string; readonly actions: ReadonlyArray<ApprovalAction> }
> = {
  "computer-task": {
    promptKey: "chat:allowComputerForThisTask2",
    actions: WITHOUT_SESSION_APPROVAL.map((action) =>
      action.decision === "accept"
        ? {
            ...action,
            labelKey: "chat:allowComputerForThisTask",
            descriptionKey: "chat:continueRoutineDesktopActionsUntilThisResponseEndsStop",
          }
        : action.decision === "decline"
          ? { ...action, descriptionKey: "chat:stopDesktopForThisTurnAgentContinuesWithoutTools" }
          : {
              ...action,
              labelKey: "chat:cancelThisRequest",
              descriptionKey: "chat:denyThisRequestUseStopToEndTheAgent",
            },
    ),
  },
  "computer-foreground": {
    promptKey: "chat:showThisOnYourScreen",
    actions: WITHOUT_SESSION_APPROVAL.map((action) =>
      action.decision === "accept"
        ? {
            ...action,
            labelKey: "chat:showOnScreenForThisTask",
            descriptionKey: "chat:computerMayBringWindowsToTheFrontUntilThis",
          }
        : action.decision === "decline"
          ? {
              ...action,
              labelKey: "chat:keepItInTheBackground",
              descriptionKey: "chat:noWindowIsRaisedTheAgentContinuesInThe",
            }
          : {
              ...action,
              labelKey: "chat:cancelThisRequest",
              descriptionKey: "chat:useStopToEndTheAgentTurn",
            },
    ),
  },
  "device-task": {
    promptKey: "chat:allowDeviceForThisTask2",
    actions: WITHOUT_SESSION_APPROVAL.map((action) =>
      action.decision === "accept"
        ? {
            ...action,
            labelKey: "chat:allowDeviceForThisTask",
            descriptionKey: "chat:continueRoutineDeviceActionsUntilThisResponseEndsStop",
          }
        : action.decision === "decline"
          ? {
              ...action,
              descriptionKey: "chat:stopDeviceControlForThisTurnAgentContinuesWithout",
            }
          : {
              ...action,
              labelKey: "chat:cancelThisRequest",
              descriptionKey: "chat:useStopToEndTheAgentTurn",
            },
    ),
  },
};

const KIND_PROMPT: Record<PendingApproval["requestKind"], string> = {
  command: "chat:approvalActions_promptCommand",
  "file-read": "chat:approvalActions_promptFileRead",
  "file-change": "chat:approvalActions_promptFileChange",
  permissions: "chat:grantThesePermissions",
  tool: "chat:approveThisToolCall",
};

const computerScopeOf = (approval: PendingApproval) =>
  approval.approvalScope ? COMPUTER_SCOPES[approval.approvalScope] : undefined;

export function approvalActionsFor(approval: PendingApproval): ReadonlyArray<ApprovalAction> {
  return (
    computerScopeOf(approval)?.actions ??
    (approval.sessionApprovalAvailable === false ? WITHOUT_SESSION_APPROVAL : APPROVAL_ACTIONS)
  );
}

export function approvalPromptKey(approval: PendingApproval): string {
  return computerScopeOf(approval)?.promptKey ?? KIND_PROMPT[approval.requestKind];
}

export const ComposerPendingApprovalPanel = function ComposerPendingApprovalPanel({
  approval,
  pendingCount,
  isResponding,
  onRespond,
  ruleAction,
}: ComposerPendingApprovalPanelProps) {
  const { t } = useTranslation();
  const parsed = parseApprovalDetail(approval.detail);
  const requestId = approval.requestId;
  const requestKey = pendingRequestInstanceKey(requestId, approval.lifecycleGeneration);
  const submissionKey = JSON.stringify([requestKey, approval.responseAttemptKey ?? null]);
  const submittedRequestKeyRef = useRef<string | null>(null);
  const computerScope = computerScopeOf(approval);
  const actions = approvalActionsFor(approval);
  const choices: ReadonlyArray<ApprovalAction | "rule"> = ruleAction
    ? actions.flatMap((action) =>
        action.decision === "accept" ? [action, "rule" as const] : [action],
      )
    : actions;

  const respondOnce = (choice: ApprovalAction | "rule") => {
    if (isResponding || submittedRequestKeyRef.current === submissionKey) return;
    submittedRequestKeyRef.current = submissionKey;
    const answer =
      choice === "rule"
        ? (ruleAction?.onSelect() ?? Promise.resolve())
        : onRespond(requestId, choice.decision, approval.lifecycleGeneration, approval.requestKind);
    void answer.catch(() => {
      // Immediate failures stay retryable; a successful dispatch keeps the claim until the request disappears or `submissionKey` changes.
      if (submittedRequestKeyRef.current === submissionKey) {
        submittedRequestKeyRef.current = null;
      }
    });
  };

  // Digit shortcuts bubble from controls inside this card only; a bare number key elsewhere must never approve a tool request.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isResponding || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (
      target instanceof HTMLElement &&
      target.closest('[contenteditable]:not([contenteditable="false"])')
    ) {
      return;
    }
    const digit = Number.parseInt(event.key, 10);
    if (Number.isNaN(digit) || digit < 1 || digit > choices.length) return;
    const choice = choices[digit - 1];
    if (!choice) return;
    event.preventDefault();
    respondOnce(choice);
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      className={cn(COMPOSER_INPUT_SURFACE_CLASS_NAME, "overflow-hidden px-3.5 py-3")}
    >
      <div className="flex items-start justify-between gap-3">
        <ApprovalPrompt approval={approval} parsed={parsed} className="text-ui-lg" />
        {pendingCount > 1 ? (
          <span className="flex h-4 shrink-0 items-center rounded bg-[var(--color-background-elevated-secondary)] px-1 text-ui-2xs font-medium tabular-nums text-muted-foreground">
            1/{pendingCount}
          </span>
        ) : null}
      </div>
      <ApprovalDetail
        parsed={parsed}
        {...(approval.permissionProfile ? { permissionProfile: approval.permissionProfile } : {})}
        {...(approval.toolName ? { toolName: approval.toolName } : {})}
        {...(approval.toolParamsDisplay ? { toolParamsDisplay: approval.toolParamsDisplay } : {})}
      />
      <div className="mt-2.5 space-y-0.5">
        {choices.map((choice, index) =>
          choice === "rule" ? (
            <ComposerChoiceRow
              key="rule"
              shortcut={index + 1}
              label={ruleAction?.label ?? ""}
              description={ruleAction?.description ?? ""}
              tone="neutral"
              disabled={isResponding}
              onSelect={() => respondOnce(choice)}
            />
          ) : (
            <ComposerChoiceRow
              key={choice.decision}
              shortcut={index + 1}
              label={t(choice.labelKey)}
              description={t(choice.descriptionKey)}
              tone={choice.tone}
              disabled={isResponding}
              onSelect={() => respondOnce(choice)}
            />
          ),
        )}
      </div>
    </div>
  );
};

/** The question an approval asks, with the tool that asks it. */
export function ApprovalPrompt({
  approval,
  parsed,
  className,
}: {
  approval: PendingApproval;
  parsed: ParsedApproval;
  className?: string;
}) {
  const { t } = useTranslation();
  const tool = computerScopeOf(approval) ? null : (approval.toolName ?? parsed.tool);
  return (
    <p className={cn("min-w-0 font-medium leading-snug text-foreground", className)}>
      {t(approvalPromptKey(approval))}
      {tool ? (
        <span className="ml-1.5 text-ui-sm font-normal text-[var(--color-text-foreground-tertiary)]">
          {tool}
        </span>
      ) : null}
    </p>
  );
}

export function ApprovalDetail({
  parsed,
  permissionProfile,
  toolName,
  toolParamsDisplay,
  wrap = false,
}: {
  parsed: ParsedApproval;
  permissionProfile?: Record<string, unknown>;
  toolName?: string;
  toolParamsDisplay?: PendingApproval["toolParamsDisplay"];
  /** Shows long commands and folders whole, where no transcript around them gives the context. */
  wrap?: boolean;
}) {
  const { t } = useTranslation();

  if (permissionProfile) {
    return (
      <div className="mt-2">
        {parsed.fallback ? (
          <p className="mb-1.5 text-ui-sm leading-snug text-[var(--color-text-foreground-tertiary)]">
            {parsed.fallback}
          </p>
        ) : null}
        <pre
          className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--color-background-elevated-secondary)] px-2.5 py-2 font-mono text-ui-sm leading-relaxed text-foreground"
          title={t("chat:requestedPermissionProfile")}
        >
          <code>{JSON.stringify(permissionProfile, null, 2)}</code>
        </pre>
      </div>
    );
  }

  if (toolName || (toolParamsDisplay?.length ?? 0) > 0) {
    return (
      <div className="mt-2">
        {parsed.fallback ? (
          <p className="text-ui-sm leading-snug text-[var(--color-text-foreground-tertiary)]">
            {parsed.fallback}
          </p>
        ) : null}
        {toolParamsDisplay && toolParamsDisplay.length > 0 ? (
          <dl className="mt-2 space-y-1 rounded-md bg-[var(--color-background-elevated-secondary)] px-2.5 py-2 text-ui-xs leading-snug">
            {toolParamsDisplay.map((parameter) => (
              <div className="grid grid-cols-[auto_1fr] gap-x-2" key={parameter.name}>
                <dt className="font-medium text-[var(--color-text-foreground-tertiary)]">
                  {parameter.displayName ?? parameter.name}
                </dt>
                <dd className="min-w-0 break-words font-mono text-muted-foreground">
                  {formatToolParameterValue(parameter.value)}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    );
  }

  if (parsed.fileName) {
    return (
      <div className="mt-2">
        <p
          className={cn(
            "text-ui-lg font-medium leading-tight text-foreground",
            wrap ? "break-all" : "truncate",
          )}
          title={
            parsed.fileDir
              ? t("chat:symbol8", { value0: parsed.fileDir, value1: parsed.fileName })
              : parsed.fileName
          }
        >
          {parsed.fileName}
        </p>
        {parsed.fileDir ? (
          <p
            className={cn(
              "mt-0.5 font-mono text-ui-xs leading-tight text-[var(--color-text-foreground-tertiary)]",
              wrap ? "break-all" : "truncate",
            )}
            title={parsed.fileDir}
          >
            {wrap ? parsed.fileDir : shortenPath(parsed.fileDir)}
          </p>
        ) : null}
      </div>
    );
  }

  const code = parsed.command ?? parsed.fallback;
  if (code) {
    return (
      <pre
        className="mt-2 overflow-hidden rounded-md bg-[var(--color-background-elevated-secondary)] px-2.5 py-1.5 font-mono text-ui-sm leading-snug text-foreground"
        title={code}
      >
        <code
          className={cn(
            "block",
            wrap ? "max-h-60 overflow-auto whitespace-pre-wrap break-words" : "truncate",
          )}
        >
          {code}
        </code>
      </pre>
    );
  }

  return (
    <p className="mt-2 text-ui text-[var(--color-text-foreground-tertiary)]">
      {t("chat:approvalActions_reviewRequest")}
    </p>
  );
}

function formatToolParameterValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null) {
    return "null";
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Detail is `toolName: JSON` clamped to ~400 chars, so JSON.parse often fails on truncation; fall back to regex extraction. */
export function parseApprovalDetail(detail: string | undefined): ParsedApproval {
  const empty: ParsedApproval = {
    tool: null,
    fileName: null,
    fileDir: null,
    command: null,
    fallback: null,
  };
  if (!detail || detail.length === 0) return empty;

  const colonIdx = detail.indexOf(": ");
  const tool = colonIdx === -1 ? null : detail.slice(0, colonIdx).trim() || null;
  const rawPayload = colonIdx === -1 ? detail : detail.slice(colonIdx + 2);
  const payload = stripTrailingEllipsis(rawPayload);

  const filePath =
    extractJsonString(payload, ["file_path", "path", "notebook_path", "filepath"]) ?? null;
  if (filePath) {
    const { name, parent } = splitPath(filePath);
    return { tool, fileName: name, fileDir: parent, command: null, fallback: null };
  }

  const command = extractJsonString(payload, ["command", "cmd"]) ?? null;
  if (command) {
    return {
      tool,
      fileName: null,
      fileDir: null,
      command: collapseWhitespace(command),
      fallback: null,
    };
  }

  const pattern = extractJsonString(payload, ["pattern", "query"]);
  if (pattern) {
    return {
      tool,
      fileName: null,
      fileDir: null,
      command: pattern,
      fallback: null,
    };
  }

  const url = extractJsonString(payload, ["url"]);
  if (url) {
    return { tool, fileName: null, fileDir: null, command: url, fallback: null };
  }

  const fallback = collapseWhitespace(payload);
  return {
    tool,
    fileName: null,
    fileDir: null,
    command: null,
    fallback: fallback.length > 0 ? fallback : null,
  };
}

function extractJsonString(payload: string, keys: ReadonlyArray<string>): string | null {
  const parsed = tryParseJson(payload);
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.length > 0) {
        return value;
      }
    }
  }

  for (const key of keys) {
    const value = regexExtractString(payload, key);
    if (value && value.length > 0) {
      return value;
    }
  }
  return null;
}

function tryParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function regexExtractString(payload: string, key: string): string | null {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*"`, "g");
  const match = pattern.exec(payload);
  if (!match) return null;

  const start = match.index + match[0].length;
  let out = "";
  for (let i = start; i < payload.length; i++) {
    const ch = payload[i];
    if (ch === "\\") {
      const next = payload[i + 1];
      if (next === undefined) break;
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else out += next;
      i += 1;
      continue;
    }
    if (ch === '"') {
      return out;
    }
    out += ch;
  }
  return out.length > 0 ? out : null;
}

function stripTrailingEllipsis(value: string): string {
  return value.replace(/\.{3}$/u, "").replace(/…$/u, "");
}

function splitPath(path: string): { name: string; parent: string | null } {
  const normalized = path.replace(/\\/g, "/");
  const trimmed = normalized.replace(/\/+$/, "");
  const lastSep = trimmed.lastIndexOf("/");
  if (lastSep === -1) {
    return { name: trimmed, parent: null };
  }
  return {
    name: trimmed.slice(lastSep + 1) || trimmed,
    parent: trimmed.slice(0, lastSep) || null,
  };
}

function shortenPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const homeMatch = normalized.match(/^\/(?:Users|home)\/[^/]+(?=\/|$)/);
  const withoutHome = homeMatch ? `~${normalized.slice(homeMatch[0].length)}` : normalized;
  const segments = withoutHome.split("/").filter((s) => s.length > 0);
  if (segments.length <= 3) {
    return withoutHome;
  }
  const leading = withoutHome.startsWith("~") ? "~" : "";
  const tail = segments.slice(-2).join("/");
  return `${leading}/…/${tail}`.replace(/^\/…/, "…");
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
