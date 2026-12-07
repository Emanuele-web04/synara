// The controller owns destination choices, the confirmation, and opening the receipt.
// Both chat context menus call this same flow without switching execution frames.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
  type RemoteThreadHandoffInput,
  type ThreadId,
} from "@synara/contracts";
import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { appHistory } from "../../appNavigation";
import { useTranslation } from "../../i18n";
import { accountStatusQueryOptions } from "../../lib/accountReactQuery";
import { CheckIcon, DeviceComputerIcon, FolderIcon } from "../../lib/icons";
import { accountStatusScope, controlAccountScope } from "../../lib/hosts/controlQueryScope";
import { readExecutionContext } from "../../lib/hosts/executionContext";
import { connectionsQueryOptions } from "../../lib/hosts/queries";
import {
  assertHandoffComputers,
  currentHandoffSession,
  handoffAccount,
  hasControllerHandoffCapability,
  listHandoffModels,
  listHandoffProviders,
  pairedHandoffComputer,
  readHandoffRecord,
  refreshHandoffThread,
  requestRemoteThreadHandoff,
  saveHandoffRecord,
  type HandoffComputer,
  type HandoffDestinationDiscovery,
  type HandoffRecord,
} from "../../lib/hosts/remoteThreadHandoff";
import { openWorkspacePath } from "../../lib/hosts/workspaceCommands";
import {
  readAvailableWorkspaceNavigation,
  readWorkspaceSessions,
  type WorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import { cn, randomUUID } from "../../lib/utils";
import { useStore } from "../../store";
import type { Project, SidebarThreadSummary, Thread } from "../../types";
import { ComposerPickerSelectPopup } from "../chat/ComposerPickerMenuPopup";
import { PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME } from "../CreateGitHubProjectFields";
import {
  PROJECT_FOLDER_LIST_CLASS_NAME,
  PROJECT_FOLDER_ROW_CLASS_NAME,
  PROJECT_FOLDER_ROW_ICON_CLASS_NAME,
} from "../ProjectFolderList";
import { ProviderIcon, ProviderOptionLabel } from "../ProviderIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  dialogFieldLabelClassName,
} from "../ui/dialog";
import { Select, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";

type SourceChat = Pick<
  Thread | SidebarThreadSummary,
  "id" | "title" | "projectId" | "archivedAt" | "latestUserMessageAt" | "latestTurn" | "session"
> & {
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
};
type ProjectChoice = Pick<Project, "id" | "name" | "cwd"> & {
  readonly defaultModelSelection?: Project["defaultModelSelection"];
};
type HandoffSelection = {
  readonly key: string;
  readonly accountScope: string;
  readonly account: NonNullable<ReturnType<typeof handoffAccount>>;
  readonly source: HandoffComputer;
  readonly sourceTitle: string;
  readonly threadId: ThreadId;
  readonly destination: HandoffComputer;
  readonly project: ProjectChoice;
};
type HandoffMenuChoice = {
  readonly id: string;
  readonly label: string;
  readonly select: () => void;
};
type ReadMenuChoices = (thread: SourceChat, owner?: WorkspaceSession) => HandoffMenuChoice[];
type HandoffStatus = {
  readonly tone: "info" | "loading" | "error" | "success";
  readonly text: string;
};

const RemoteThreadHandoffMenuContext = createContext<ReadMenuChoices>(() => []);
export const useRemoteThreadHandoffMenu = () => useContext(RemoteThreadHandoffMenuContext);

function destinationProjects(computer: HandoffComputer): readonly ProjectChoice[] {
  return computer.session
    ? (currentHandoffSession(computer.session)?.summary?.projects.filter(
        (project) => project.kind === "project" && project.section === "projects",
      ) ?? [])
    : useStore.getState().projects.filter((project) => project.kind === "project");
}

function sourceEligible(thread: SourceChat): boolean {
  const session = thread.session?.orchestrationStatus;
  return (
    !thread.archivedAt &&
    Boolean(thread.latestUserMessageAt) &&
    thread.latestTurn?.state !== "running" &&
    session !== "running" &&
    session !== "starting" &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput
  );
}

// Read the authoritative menu inputs only when a chat's menu opens.
export function RemoteThreadHandoffProvider({ children }: { readonly children: ReactNode }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [dialog, setDialog] = useState<HandoffSelection | null>(null);
  const controllerMode = readExecutionContext()?.remote === null;
  const { data: accountStatus } = useQuery({
    ...accountStatusQueryOptions(),
    enabled:
      controllerMode && Boolean(readExecutionContext()?.controller.capabilities.remoteConnections),
  });
  const readMenuChoices = useCallback<ReadMenuChoices>(
    (thread, owner) => {
      const context = readExecutionContext();
      if (!context || !hasControllerHandoffCapability()) return [];
      const status = client.getQueryData(accountStatusQueryOptions().queryKey);
      const account = handoffAccount(status);
      if (!status || !account) return [];
      const scope = accountStatusScope(status);
      if (scope !== controlAccountScope()) return [];
      const connections = client.getQueryData(connectionsQueryOptions().queryKey);
      const local = {
        environmentId: context.controller.environmentId,
        label: context.controller.label,
        session: null,
      };
      const source = owner ? pairedHandoffComputer(owner, account, connections, false) : local;
      if (!source) return [];
      const canStart =
        sourceEligible(thread) &&
        destinationProjects(source).some((project) => project.id === thread.projectId) &&
        (!owner || pairedHandoffComputer(owner, account, connections, true) !== null);
      const peers = readWorkspaceSessions().flatMap((session) => {
        const peer = pairedHandoffComputer(session, account, connections, true);
        return peer ? [peer] : [];
      });
      return [local, ...peers].flatMap((destination) => {
        if (destination.environmentId === source.environmentId) return [];
        return destinationProjects(destination).flatMap((project) => {
          const key = `synara:remote-thread-handoff:v1:${JSON.stringify([
            context.controller.environmentId,
            scope,
            source.environmentId,
            source.session?.host.hostId ?? null,
            thread.id,
            destination.environmentId,
            destination.session?.host.hostId ?? null,
            project.id,
          ])}`;
          if (!canStart) {
            try {
              if (!readHandoffRecord(key)) return [];
            } catch {
              return [];
            }
          }
          return [
            {
              id: key,
              label: t("chat:remoteHandoff_destination", {
                project: project.name,
                computer: destination.label,
              }),
              select: () =>
                setDialog({
                  key,
                  accountScope: scope,
                  account,
                  source,
                  sourceTitle: thread.title,
                  threadId: thread.id,
                  destination,
                  project,
                }),
            },
          ];
        });
      });
    },
    [client, t],
  );

  return (
    <RemoteThreadHandoffMenuContext value={readMenuChoices}>
      {children}
      {dialog && accountStatus && accountStatusScope(accountStatus) === dialog.accountScope ? (
        <RemoteThreadHandoffDialog
          key={dialog.key}
          selection={dialog}
          onClose={() => setDialog((current) => (current === dialog ? null : current))}
        />
      ) : null}
    </RemoteThreadHandoffMenuContext>
  );
}

function readRecord(selection: HandoffSelection): { record: HandoffRecord | null; error?: string } {
  try {
    const record = readHandoffRecord(selection.key);
    if (!record) return { record };
    const { request, result, destinationPath } = record;
    const scope = request.controllerScope;
    if (
      request.mode !== "workspace" ||
      scope?.accountAuthority !== selection.account.accountAuthority ||
      scope.userId !== selection.account.userId ||
      scope.organizationId !== selection.account.organizationId ||
      scope.sourceHostId !== selection.source.session?.host.hostId ||
      scope.destinationHostId !== selection.destination.session?.host.hostId ||
      request.source.environmentId !== selection.source.environmentId ||
      request.source.threadId !== selection.threadId ||
      request.destination.environmentId !== selection.destination.environmentId ||
      request.destination.projectId !== selection.project.id ||
      (result &&
        (result.operationId !== request.operationId ||
          result.environmentId !== request.destination.environmentId ||
          result.projectId !== request.destination.projectId))
    ) {
      throw new Error("Handoff identity mismatch");
    }
    if (!result && !record.rejected && destinationPath !== selection.project.cwd) {
      return { record: null, error: "chat:remoteHandoff_savedProjectChanged" };
    }
    return { record };
  } catch {
    return { record: null, error: "chat:remoteHandoff_storageUnavailable" };
  }
}

function RemoteThreadHandoffDialog({
  selection,
  onClose,
}: {
  readonly selection: HandoffSelection;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const destinationLabelId = useId();
  const providerLabelId = useId();
  const modelLabelId = useId();
  const [initial] = useState(() => readRecord(selection));
  const [record, setRecord] = useState(initial.record);
  const [freshFrom, setFreshFrom] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { destination, project } = selection;
  const defaultModel = project.defaultModelSelection;
  const [instanceId, setInstanceId] = useState(
    defaultModel ? resolveModelSelectionInstanceId(defaultModel) : null,
  );
  const [model, setModel] = useState<string | null>(null);

  // Only project-scoped provider reads cross a remote frame's owning boundary.
  const destinationDiscovery = (): HandoffDestinationDiscovery | null => {
    if (!destination.session) {
      return {
        providers: listHandoffProviders,
        models: (_projectId, provider) => listHandoffModels(project.cwd, provider),
        hasThread: (projectId, threadId) =>
          refreshHandoffThread(projectId, threadId, assertProject),
      };
    }
    const session = currentHandoffSession(destination.session);
    return session ? (readAvailableWorkspaceNavigation(session)?.handoffDestination ?? null) : null;
  };
  const providers = useQuery({
    queryKey: ["remoteThreadHandoffProviders", selection.key, project.cwd],
    enabled: !record && !initial.error,
    queryFn: async () => {
      const discovery = destinationDiscovery();
      if (!discovery)
        throw new Error(t("chat:remoteHandoff_reconnect", { name: destination.label }));
      return discovery.providers(project.id);
    },
  });
  const selectedProvider = providers.data?.find((provider) => provider.instanceId === instanceId);
  const models = useQuery({
    queryKey: ["remoteThreadHandoffModels", selection.key, project.cwd, instanceId],
    enabled: !record && Boolean(selectedProvider),
    queryFn: async () => {
      const discovery = destinationDiscovery();
      if (!discovery || !selectedProvider)
        throw new Error(t("chat:remoteHandoff_reconnect", { name: destination.label }));
      return discovery.models(project.id, selectedProvider);
    },
  });
  const modelSlug =
    model ??
    (selectedProvider?.provider === defaultModel?.provider &&
    instanceId === (defaultModel && resolveModelSelectionInstanceId(defaultModel))
      ? defaultModel?.model
      : null);
  const selectedModel = models.data?.find((entry) => entry.slug === modelSlug);
  const canSend = Boolean(
    record?.result || (record && !record.rejected) || (selectedProvider && selectedModel),
  );

  const assertProject = () => {
    if (controlAccountScope() !== selection.accountScope) {
      throw new Error(t("chat:remoteHandoff_accountChanged"));
    }
    if (
      !destinationProjects(destination).some(
        (current) => current.id === project.id && current.cwd === project.cwd,
      )
    ) {
      throw new Error(t("chat:remoteHandoff_projectChanged"));
    }
  };

  const run = async () => {
    if (lock.current || !canSend || initial.error) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    let submitted: HandoffRecord | undefined;
    try {
      await assertHandoffComputers({ ...selection, requireSourceOnline: !record });
      assertProject();
      // Reserve the operation before releasing the browser-wide lock. Other
      // windows can recover it while this window is still awaiting the reply.
      const reserve = (): HandoffRecord => {
        const saved = readRecord(selection);
        if (saved.error) throw new Error(t(saved.error));
        if (saved.record?.request.operationId !== freshFrom && saved.record) return saved.record;
        if (!selectedProvider || !selectedModel) {
          throw new Error(t("chat:remoteHandoff_model"));
        }
        const request: RemoteThreadHandoffInput = {
          operationId: randomUUID(),
          source: { environmentId: selection.source.environmentId, threadId: selection.threadId },
          destination: {
            environmentId: destination.environmentId,
            projectId: project.id,
            model: {
              provider: selectedProvider.provider,
              instanceId: selectedProvider.instanceId,
              model: selectedModel.slug,
            },
          },
          mode: "workspace",
          controllerScope: {
            ...selection.account,
            ...(selection.source.session
              ? { sourceHostId: selection.source.session.host.hostId }
              : {}),
            ...(destination.session ? { destinationHostId: destination.session.host.hostId } : {}),
          },
        };
        const pending = { request, destinationPath: project.cwd };
        saveHandoffRecord(selection.key, pending);
        return pending;
      };
      const existing = navigator.locks
        ? await navigator.locks.request(selection.key, reserve)
        : reserve();
      if (existing.result) {
        const path = `/${encodeURIComponent(existing.result.threadId)}`;
        const discovery = destinationDiscovery();
        if (!discovery || !(await discovery.hasThread(project.id, existing.result.threadId))) {
          throw new Error(t("chat:remoteHandoff_chatMissing"));
        }
        await assertHandoffComputers({ ...selection, requireSourceOnline: false });
        assertProject();
        if (destination.session) {
          openWorkspacePath(destination.session, path);
        } else {
          appHistory.push(path);
        }
        onClose();
        return;
      }
      const { request } = existing;
      submitted = existing;
      setRecord(existing);
      const result = await requestRemoteThreadHandoff(request);
      if (
        result.operationId !== request.operationId ||
        result.environmentId !== request.destination.environmentId ||
        result.projectId !== request.destination.projectId
      ) {
        throw new Error(t("chat:remoteHandoff_unconfirmed"));
      }
      const confirmed = { ...existing, result };
      saveHandoffRecord(selection.key, confirmed);
      await assertHandoffComputers({ ...selection, requireSourceOnline: false });
      setRecord(confirmed);
    } catch (failure) {
      if (
        submitted &&
        failure &&
        typeof failure === "object" &&
        "code" in failure &&
        failure.code === REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE
      ) {
        const rejected = { ...submitted, rejected: true } as const;
        const markRejected = () => {
          const saved = readRecord(selection).record;
          if (saved?.request.operationId === rejected.request.operationId && !saved.result) {
            saveHandoffRecord(selection.key, rejected);
            setRecord(rejected);
          }
        };
        try {
          if (navigator.locks) await navigator.locks.request(selection.key, markRejected);
          else markRejected();
        } catch {
          // Keep the original operation recoverable if this browser can no longer write.
        }
      }
      setError(failure instanceof Error ? failure.message : t("chat:remoteHandoff_unconfirmed"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const discoveryError = providers.error ?? models.error;
  const refreshProviders = providers.error || providers.data?.length === 0;
  const canRefresh = !record && (refreshProviders || models.error || models.data?.length === 0);
  const status: HandoffStatus | null = initial.error
    ? { tone: "error", text: t(initial.error) }
    : error
      ? { tone: "error", text: error }
      : record?.result
        ? { tone: "success", text: t("chat:remoteHandoff_complete") }
        : record
          ? busy
            ? { tone: "loading", text: t("chat:remoteHandoff_sending") }
            : record.rejected
              ? { tone: "error", text: t("chat:remoteHandoff_rejected") }
              : { tone: "info", text: t("chat:remoteHandoff_pending") }
          : discoveryError
            ? { tone: "error", text: t("chat:remoteHandoff_discoveryFailed") }
            : providers.isFetching || models.isFetching
              ? { tone: "loading", text: t("chat:remoteHandoff_loadingProviders") }
              : providers.data?.length === 0
                ? { tone: "info", text: t("chat:remoteHandoff_noProviders") }
                : models.data?.length === 0
                  ? { tone: "info", text: t("chat:remoteHandoff_noModels") }
                  : null;
  const sentModel = record?.request.destination.model;
  const fieldLabelClassName = cn("block", dialogFieldLabelClassName, "text-ui text-foreground");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("chat:remoteHandoff_title")}</DialogTitle>
          {!record ? (
            <DialogDescription>
              {t("chat:remoteHandoff_included", {
                title: selection.sourceTitle,
                computer: selection.source.label,
              })}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="mt-2 space-y-2">
            <span id={destinationLabelId} className={fieldLabelClassName}>
              {t("chat:remoteHandoff_destinationLabel")}
            </span>
            <div
              aria-labelledby={destinationLabelId}
              role="group"
              className={PROJECT_FOLDER_LIST_CLASS_NAME}
            >
              <div className={PROJECT_FOLDER_ROW_CLASS_NAME}>
                <FolderIcon className={PROJECT_FOLDER_ROW_ICON_CLASS_NAME} aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-ui text-foreground">{project.name}</span>
                  <span
                    className="truncate text-ui-xs text-[var(--color-text-foreground-tertiary)]"
                    dir="auto"
                    title={record?.destinationPath ?? project.cwd}
                  >
                    {record?.destinationPath ?? project.cwd}
                  </span>
                </span>
                <span className="flex max-w-[45%] shrink-0 items-center gap-1.5 text-ui-sm text-muted-foreground">
                  <DeviceComputerIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{destination.label}</span>
                </span>
              </div>
              {sentModel ? (
                <div className={PROJECT_FOLDER_ROW_CLASS_NAME}>
                  <ProviderIcon provider={sentModel.provider} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-ui text-foreground">
                    {sentModel.model}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
          {!record && !initial.error ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-2">
                <span id={providerLabelId} className={fieldLabelClassName}>
                  {t("chat:remoteHandoff_providerLabel")}
                </span>
                <Select
                  value={selectedProvider?.instanceId ?? null}
                  disabled={!providers.data?.length}
                  onValueChange={(value) => {
                    setInstanceId(value);
                    setModel(null);
                  }}
                >
                  <SelectTrigger
                    aria-labelledby={providerLabelId}
                    className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "w-full")}
                  >
                    <SelectValue placeholder={t("chat:remoteHandoff_provider")}>
                      {selectedProvider ? (
                        <ProviderOptionLabel
                          provider={selectedProvider.provider}
                          label={selectedProvider.label}
                        />
                      ) : null}
                    </SelectValue>
                  </SelectTrigger>
                  <ComposerPickerSelectPopup align="start">
                    {providers.data?.map((provider) => (
                      <SelectItem key={provider.instanceId} value={provider.instanceId}>
                        <ProviderOptionLabel provider={provider.provider} label={provider.label} />
                      </SelectItem>
                    ))}
                  </ComposerPickerSelectPopup>
                </Select>
              </div>
              <div className="min-w-0 space-y-2">
                <span id={modelLabelId} className={fieldLabelClassName}>
                  {t("chat:remoteHandoff_modelLabel")}
                </span>
                <Select
                  value={selectedModel?.slug ?? null}
                  onValueChange={setModel}
                  disabled={!models.data?.length}
                >
                  <SelectTrigger
                    aria-labelledby={modelLabelId}
                    className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "w-full")}
                  >
                    <SelectValue placeholder={t("chat:remoteHandoff_model")}>
                      {selectedModel?.name}
                    </SelectValue>
                  </SelectTrigger>
                  <ComposerPickerSelectPopup align="start">
                    {models.data?.map((entry) => (
                      <SelectItem key={entry.slug} value={entry.slug}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </ComposerPickerSelectPopup>
                </Select>
              </div>
            </div>
          ) : null}
          {status ? (
            <div className="flex items-start gap-2">
              <p
                role={status.tone === "error" ? "alert" : "status"}
                className={cn(
                  "flex min-w-0 flex-1 gap-2 text-ui leading-snug",
                  status.tone === "error" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {status.tone === "loading" ? (
                  <Spinner aria-hidden="true" role="presentation" className="h-lh w-3.5 shrink-0" />
                ) : status.tone === "success" ? (
                  <CheckIcon aria-hidden="true" className="h-lh w-3.5 shrink-0 text-success" />
                ) : null}
                <span className="min-w-0">{status.text}</span>
              </p>
              {canRefresh ? (
                <Button
                  variant="ghost"
                  size="chip"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  disabled={providers.isFetching || models.isFetching}
                  onClick={() => void (refreshProviders ? providers.refetch() : models.refetch())}
                >
                  {t("chat:remoteHandoff_refreshOptions")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {record?.result || record?.rejected ? (
            <Button
              size="sm"
              variant="ghost"
              className="sm:me-auto"
              disabled={busy}
              onClick={() => {
                setFreshFrom(record.request.operationId);
                setRecord(null);
                setError(null);
                setInstanceId(defaultModel ? resolveModelSelectionInstanceId(defaultModel) : null);
                setModel(null);
              }}
            >
              {t("chat:remoteHandoff_startNew")}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={onClose} disabled={busy}>
            {record ? t("chat:remoteHandoff_close") : t("common:form_cancel")}
          </Button>
          {!record?.rejected ? (
            <Button
              size="sm"
              disabled={busy || !canSend || Boolean(initial.error)}
              onClick={() => void run()}
            >
              {busy
                ? record?.result
                  ? t("chat:remoteHandoff_opening")
                  : t("chat:remoteHandoff_sendingAction")
                : record?.result
                  ? t("chat:remoteHandoff_open")
                  : record
                    ? t("chat:remoteHandoff_retry")
                    : t("chat:remoteHandoff_confirm")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
