import { readExecutionContext } from "../lib/hosts/executionContext";
import { appHistory } from "../appNavigation";
import { ComputerPicker, useWorkspaceComputers } from "./hosts/ComputerPicker";
import { FolderPathInput } from "../lib/hosts/FolderPathInput";
import { showExecutionFolderPicker } from "../lib/hosts/ExecutionFolderPicker";
import { readAvailableWorkspaceNavigation } from "../lib/hosts/workspaceSessions";
import { readWorkspaceFrame, workspaceRoute } from "../lib/hosts/workspaceFrame";
import { useRemoteProjectSpacesStore } from "../remoteProjectSpacesStore";
// FILE: CreateProjectDialog.tsx
// Purpose: Single entry point for adding a project — typed path, source folders
//          (drag/drop or native browse; extra folders make a multi-folder project),
//          and destination Space.
// Layer: Web UI dialog
// Exports: CreateProjectDialog, CreateProjectSubmitValue

import {
  type GitHubProjectProvisionProgressEvent,
  type ProjectId,
  type SpaceId,
  WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY,
} from "@synara/contracts";
import { parseGitHubRepositoryInput } from "@synara/shared/githubRepository";
import { describeErrorMessage } from "@synara/shared/errorMessages";
import { findProjectFolderProblem } from "@synara/shared/projectFolders";
import { normalizeProjectDirectoryName } from "@synara/shared/projectDirectoryName";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { isElectron } from "../env";
import { useAdditionalProjectFolders } from "../hooks/useAdditionalProjectFolders";
import { useWindowFolderDrop } from "../hooks/useWindowFolderDrop";
import { VOID_SPACE_KEY, spaceKey, toSpaceIconName } from "../lib/spaceGrouping";
import { createSpace } from "../lib/spaces";
import { readNativeApi, readNativeApiServerCapability } from "../nativeApi";
import { randomUUID } from "../lib/utils";
import { joinProjectPath } from "../lib/projectPaths";
import type { Space } from "../types";
import { useVoidSpace } from "../voidSpaceStore";
import { cn } from "~/lib/utils";

import { FolderAddIcon, FolderIcon } from "~/lib/icons";
import {
  CreateGitHubProjectFields,
  PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME,
} from "./CreateGitHubProjectFields";
import { ProjectFolderAddRow, ProjectFolderList } from "./ProjectFolderList";
import { ProjectSourceSegmentedPicker } from "./ProjectSourceSegmentedPicker";
import { describeAddProjectError } from "./Sidebar.logic";
import { SpaceEditorDialog, type SpaceEditorValue } from "./SpaceEditorDialog";
import { SpaceIcon } from "./SpaceIcon";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  dialogCapsulePrimaryButtonClassName,
  dialogCapsuleSecondaryButtonClassName,
  dialogFieldLabelClassName,
} from "./ui/dialog";
import { ComposerPickerSelectPopup } from "./chat/ComposerPickerMenuPopup";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Select, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { CentralIcon } from "~/lib/central-icons";
import { useTranslation } from "~/i18n";
import { settleAttempt } from "~/lib/settle";

interface CreateLocalProjectSubmitValue {
  readonly source: "local";
  readonly name: string;
  readonly workspaceRoot: string;
  /** Extra source folders of a multi-folder project; `workspaceRoot` is the primary one. */
  readonly additionalFolders: ReadonlyArray<string>;
  /** Destination Space; `null` is Void (unassigned). */
  readonly spaceId: SpaceId | null;
  /** True when the path was typed/edited by hand, so a missing folder may be created. */
  readonly createIfMissing: boolean;
}

interface CreateGitHubProjectSubmitValue {
  readonly source: "github";
  readonly operationId: string;
  readonly repository: string;
  readonly destinationParent: string;
  readonly directoryName: string;
  readonly spaceId: SpaceId | null;
}

export type CreateProjectSubmitValue =
  | CreateLocalProjectSubmitValue
  | CreateGitHubProjectSubmitValue;

export interface CreateProjectSubmitOptions {
  readonly signal: AbortSignal;
}

export function CreateProjectDialog(props: {
  open: boolean;
  githubProvisioningAvailable: boolean;
  spaces: ReadonlyArray<Space>;
  spacesEnabled?: boolean;
  activeSpaceId: SpaceId | null;
  defaultCloneParent: string;
  onOpenChange: (open: boolean) => void;
  onOpenRemoteProject?: (href: string) => Promise<void>;
  onSubmit: (value: CreateProjectSubmitValue, options: CreateProjectSubmitOptions) => Promise<void>;
}) {
  const { t } = useTranslation();

  const { computers, sessions, localId, navigate } = useWorkspaceComputers();
  const [computerId, setComputerId] = useState(localId);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const remote = computerId !== localId;
  const selectedComputer = computers.find((computer) => computer.id === computerId);
  const remoteSession = sessions.find(
    (session) => session.host.executionScope.environmentId === computerId,
  );
  const githubAvailable = remote
    ? selectedComputer?.available === true && Boolean(remoteSession?.navigation?.cloneGitHubProject)
    : props.githubProvisioningAvailable;
  const githubUnavailableReason = remote
    ? selectedComputer?.available
      ? t("git:cloneHostNeedsUpdate")
      : t("git:cloneHostUnavailable")
    : t("workspace:updateTheSynaraServerToAddGitHubProjects");
  const dialogGeneration = useRef(0);
  const [source, setSource] = useState<"local" | "github">("local");
  const [path, setPath] = useState("");
  const [repositoryInput, setRepositoryInput] = useState("");
  const [destinationParent, setDestinationParent] = useState("");
  const [directoryName, setDirectoryName] = useState("");
  // Read only by the repository-input handler, so a ref avoids a render per edit.
  const directoryNameEditedRef = useRef(false);
  const [provisionProgress, setProvisionProgress] = useState<string | null>(null);
  /**
   * The last path delivered verbatim by the native picker or an OS drop. Those
   * folders exist by construction, so only hand-typed (or hand-edited) paths
   * opt into create-if-missing — the same split the old Browse/Type-path pair had.
   */
  const [pickedPath, setPickedPath] = useState<string | null>(null);
  const [selectedSpaceKey, setSelectedSpaceKey] = useState<string>(VOID_SPACE_KEY);
  const [spaceEditorOpen, setSpaceEditorOpen] = useState(false);
  /**
   * A space created from this dialog, kept locally until the refreshed shell
   * snapshot delivers it through `props.spaces` — otherwise submitting right
   * after creating would not find the id and silently fall back to Void.
   */
  const [createdSpace, setCreatedSpace] = useState<Space | null>(null);
  const [isPickingFolder, setIsPickingFolder] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /** Extra folders after the primary `path`, in display order. */
  const {
    additionalFolders,
    setAdditionalFolders,
    addFolder: addAdditionalFolder,
    removeFolder: removeAdditionalFolder,
  } = useAdditionalProjectFolders({ primary: path.trim(), onProblem: setFormError });
  const openedRef = useRef(false);
  const submitAbortRef = useRef<AbortController | null>(null);
  const activeOperationIdRef = useRef<string | null>(null);
  const fieldId = useId();
  const pathInputId = `${fieldId}-path`;
  const nameInputId = `${fieldId}-name`;
  const additionalFolderInputId = `${fieldId}-additional-folder`;
  const repositoryInputId = `${fieldId}-repository`;
  const destinationParentInputId = `${fieldId}-destination-parent`;
  const directoryNameInputId = `${fieldId}-directory-name`;
  const submitButtonId = `${fieldId}-submit`;
  const sourceFolderLabelId = `${fieldId}-source-folder`;
  const spaceLabelId = `${fieldId}-space`;
  const errorId = `${fieldId}-error`;

  useEffect(() => {
    // Seed on the closed -> open transition only, mirroring SpaceEditorDialog.
    if (props.open === openedRef.current) return;
    openedRef.current = props.open;
    if (!props.open) return;
    dialogGeneration.current += 1;
    const requestedComputer =
      appHistory.location.pathname === "/remote"
        ? new URLSearchParams(appHistory.location.search).get("environment")
        : null;
    setComputerId(requestedComputer ?? localId);
    setName("");
    setNameEdited(false);
    setSource("local");
    setPath("");
    setAdditionalFolders([]);
    setRepositoryInput("");
    setDestinationParent(
      requestedComputer && requestedComputer !== localId ? "~/" : props.defaultCloneParent,
    );
    setDirectoryName("");
    directoryNameEditedRef.current = false;
    setProvisionProgress(null);
    submitAbortRef.current = null;
    activeOperationIdRef.current = null;
    setPickedPath(null);
    setSelectedSpaceKey(spaceKey(props.activeSpaceId));
    setSpaceEditorOpen(false);
    setCreatedSpace(null);
    setIsPickingFolder(false);
    setSubmitting(false);
    setFormError(null);
    // Deferred a frame: the dialog moves focus itself on open, so focusing the
    // name field has to happen after that lands or it is immediately undone.
    const frame = requestAnimationFrame(() => document.getElementById(nameInputId)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [
    localId,
    nameInputId,
    props.activeSpaceId,
    props.defaultCloneParent,
    props.open,
    setAdditionalFolders,
  ]);

  // Adjusted during render: GitHub became unavailable while it was the selected source.
  if (!submitting && !githubAvailable && source === "github") {
    setSource("local");
  }

  const browseFolders =
    !props.open || !selectedComputer?.available
      ? undefined
      : remote
        ? remoteSession?.navigation?.browseFolders
        : readNativeApi()?.filesystem?.browse;
  const trimmedPath = path.trim();
  const parsedRepository = parseGitHubRepositoryInput(repositoryInput);
  const trimmedDestinationParent = destinationParent.trim();
  const trimmedDirectoryName = directoryName.trim();
  const normalizedDirectoryName = normalizeProjectDirectoryName(directoryName);
  const formErrorMeaning = formError ? describeAddProjectError(formError) : null;
  const spaces =
    createdSpace && !props.spaces.some((space) => space.id === createdSpace.id)
      ? [...props.spaces, createdSpace]
      : props.spaces;
  const voidSpace = useVoidSpace();

  useEffect(() => {
    if (!props.open || remote) return;
    const api = readNativeApi();
    if (!api) return;
    return api.projects.onProvisionProgress((event: GitHubProjectProvisionProgressEvent) => {
      if (event.operationId !== activeOperationIdRef.current) return;
      if (event.kind === "completed") {
        setProvisionProgress("Project added");
        return;
      }
      setProvisionProgress(event.message);
    });
  }, [props.open, remote]);

  const applyPickedFolder = (picked: string) => {
    setPath(picked);
    if (!nameEdited) setName(picked.split(/[/\\]/).findLast(Boolean) ?? picked);
    setPickedPath(picked);
    setFormError(
      picked !== picked.trim() ? t("workspace:projectFolderPathWhitespaceUnsupported") : null,
    );
    // Land focus on the confirm button so a plain Enter finishes the flow.
    requestAnimationFrame(() => document.getElementById(submitButtonId)?.focus());
  };

  const applyDestinationParent = (picked: string) => {
    setDestinationParent(picked);
    setFormError(
      picked !== picked.trim() ? t("workspace:projectFolderPathWhitespaceUnsupported") : null,
    );
    requestAnimationFrame(() => document.getElementById(directoryNameInputId)?.focus());
  };

  // Replaces the primary folder (`path`); the rest keep their order.
  const setFolders = (folders: ReadonlyArray<string>) => {
    const [primary = "", ...rest] = folders;
    setPath(primary);
    // Extra folders must already exist, so one promoted to primary never opts into
    // create-if-missing; only a primary typed into the path field does.
    setPickedPath(primary || null);
    setAdditionalFolders(rest);
    setFormError(null);
  };
  const folders = trimmedPath ? [path, ...additionalFolders] : [];
  const makeFolderPrimary = (index: number) =>
    setFolders([folders[index]!, ...folders.filter((_, candidate) => candidate !== index)]);
  const removeFolder = (index: number) => {
    if (index === 0) setFolders(additionalFolders);
    else removeAdditionalFolder(index);
  };

  const handleBrowse = async (mode: "primary" | "additional" = "primary") => {
    if (isPickingFolder || submitting) return;
    const api = readNativeApi();
    if (!api) {
      setFormError(t("workspace:theAppServerIsUnavailable"));
      return;
    }
    if (!selectedComputer?.available || (remote && !remoteSession?.navigation)) {
      setFormError("This computer is unavailable. Reconnect it or choose another computer.");
      return;
    }
    const generation = dialogGeneration.current;
    const selectedNavigation = remoteSession?.navigation;
    const createRemoteFolder = selectedNavigation?.createFolder;
    const connectionIsCurrent = () =>
      remoteSession &&
      selectedNavigation &&
      readAvailableWorkspaceNavigation(remoteSession) === selectedNavigation;
    setIsPickingFolder(true);
    // The try/catch lives in `settleAttempt`: React Compiler cannot lower a `throw` or a
    // value block inside a component's try. `false` means "stop, a newer dialog owns state".
    const finished = await settleAttempt(
      async () => {
        const picked =
          !remote && isElectron
            ? await api.dialogs.pickFolder()
            : await showExecutionFolderPicker({
                label: selectedComputer.label,
                createFolder: remote
                  ? createRemoteFolder &&
                    ((input) => {
                      if (generation !== dialogGeneration.current || !connectionIsCurrent())
                        throw new Error(t("workspace:folderPickerConnectionChanged"));
                      return createRemoteFolder(input);
                    })
                  : readNativeApiServerCapability(WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY)
                    ? api.filesystem.createFolder
                    : undefined,
                browse: remote
                  ? selectedNavigation!.browseFolders
                  : (input) => api.filesystem.browse(input),
              });
        if (generation !== dialogGeneration.current) return false;
        if (remote && !connectionIsCurrent())
          throw new Error(t("workspace:folderPickerConnectionChanged"));
        if (picked) {
          if (mode === "additional") addAdditionalFolder(picked);
          else if (source === "github") applyDestinationParent(picked);
          else applyPickedFolder(picked);
        }
        return true;
      },
      (error) => {
        if (generation !== dialogGeneration.current) return false;
        setFormError(
          error instanceof Error
            ? error.message
            : t("workspace:projectPicker_unableToOpenFolderPicker"),
        );
        return true;
      },
    );
    if (finished) setIsPickingFolder(false);
  };

  // While the dialog is open it is the only interactive surface, so a folder dropped
  // anywhere in the window counts (see useWindowFolderDrop).
  const isDropTarget = useWindowFolderDrop({
    enabled: props.open && isElectron && !remote && source === "local",
    // With a primary folder in place, another dropped folder joins the project.
    onFolder: (dropped) => {
      if (trimmedPath) addAdditionalFolder(dropped);
      else applyPickedFolder(dropped);
    },
    onError: setFormError,
  });

  const submit = async () => {
    if (submitting) return;
    if (!selectedComputer?.available) {
      setFormError("This computer is unavailable. Reconnect it or choose another computer.");
      return;
    }
    // Project registration canonicalizes paths. Reject instead of registering a trimmed sibling.
    if (
      source === "local"
        ? path !== trimmedPath || additionalFolders.some((folder) => folder !== folder.trim())
        : destinationParent !== trimmedDestinationParent
    ) {
      setFormError(t("workspace:projectFolderPathWhitespaceUnsupported"));
      return;
    }
    // The confirm button stays enabled (and white) like the reference dialog;
    // an empty submit explains what is missing instead of being unclickable.
    if (source === "local" && trimmedPath.length === 0) {
      setFormError(
        remote
          ? "Type a path on the remote computer, or browse its folders."
          : "Choose a source folder or type its path.",
      );
      return;
    }
    const folderProblem =
      source === "local" && additionalFolders.length > 0
        ? findProjectFolderProblem([trimmedPath, ...additionalFolders])
        : null;
    if (folderProblem) {
      setFormError(folderProblem);
      return;
    }
    if (source === "github" && !parsedRepository) {
      setFormError(t("workspace:enterAGitHubRepositoryAsOwnerRepositoryOrA"));
      return;
    }
    if (source === "github" && !githubAvailable) {
      setFormError(githubUnavailableReason);
      return;
    }
    if (source === "github" && trimmedDestinationParent.length === 0) {
      setFormError(t("workspace:chooseTheParentFolderWhereTheRepositoryShouldBe"));
      return;
    }
    if (source === "github" && !normalizedDirectoryName) {
      setFormError(t("workspace:chooseAValidFolderNameWithoutSlashesReservedDevice"));
      return;
    }
    setSubmitting(true);
    setFormError(null);
    setProvisionProgress(source === "github" ? "Validating repository" : null);
    const generation = dialogGeneration.current;
    const abortController = new AbortController();
    submitAbortRef.current = abortController;
    await settleAttempt(
      async () => {
        const spaceId = props.spacesEnabled
          ? (spaces.find((space) => space.id === selectedSpaceKey)?.id ?? null)
          : null;
        if (remote) {
          const navigation = remoteSession?.navigation;
          if (!navigation) throw new Error("This computer is no longer connected.");
          const operationId = randomUUID();
          activeOperationIdRef.current = source === "github" ? operationId : null;
          let result: { projectId: ProjectId; path: string; created?: boolean };
          if (source === "github") {
            if (!navigation.cloneGitHubProject) throw new Error(githubUnavailableReason);
            result = await navigation.cloneGitHubProject(
              {
                operationId,
                repository: parsedRepository ?? repositoryInput.trim(),
                destinationParent: trimmedDestinationParent,
                directoryName: normalizedDirectoryName ?? trimmedDirectoryName,
              },
              {
                signal: abortController.signal,
                onProgress: (event) => {
                  if (
                    generation !== dialogGeneration.current ||
                    activeOperationIdRef.current !== event.operationId
                  )
                    return;
                  setProvisionProgress(
                    event.kind === "completed" ? "Project added" : event.message,
                  );
                },
              },
            );
          } else {
            result = await navigation.createProject({
              name: name.trim(),
              workspaceRoot: trimmedPath,
              additionalFolders,
              createIfMissing: path !== pickedPath,
            });
          }
          if (generation !== dialogGeneration.current) return;
          if (readAvailableWorkspaceNavigation(remoteSession) !== navigation)
            throw new Error("The connection changed. Reconnect to view the project.");
          if (spaceId !== null && result.created) {
            useRemoteProjectSpacesStore
              .getState()
              .assignSpace({ environmentId: computerId, projectId: result.projectId }, spaceId);
          }
          // Keep the dialog open until the controller commits the destination.
          // Closing earlier lets empty-Space recovery restore a competing local draft.
          const href = workspaceRoute(computerId, result.path);
          if (props.onOpenRemoteProject && !readWorkspaceFrame()) {
            await props.onOpenRemoteProject(href);
          } else {
            navigate(href);
          }
        } else if (source === "github") {
          const operationId = randomUUID();
          activeOperationIdRef.current = operationId;
          await props.onSubmit(
            {
              source: "github",
              operationId,
              repository: parsedRepository ?? repositoryInput.trim(),
              destinationParent: trimmedDestinationParent,
              directoryName: normalizedDirectoryName ?? trimmedDirectoryName,
              spaceId,
            },
            { signal: abortController.signal },
          );
        } else {
          await props.onSubmit(
            {
              source: "local",
              name: name.trim(),
              workspaceRoot: trimmedPath,
              additionalFolders,
              spaceId,
              createIfMissing: path !== pickedPath,
            },
            { signal: abortController.signal },
          );
        }
        if (generation !== dialogGeneration.current) return;
        submitAbortRef.current = null;
        activeOperationIdRef.current = null;
        props.onOpenChange(false);
      },
      (error) => {
        if (generation !== dialogGeneration.current) return;
        submitAbortRef.current = null;
        activeOperationIdRef.current = null;
        setFormError(
          abortController.signal.aborted
            ? source === "github"
              ? remote
                ? t("git:cloneCancelledCheckProjects")
                : t("workspace:gitHubCloneCancelledYouCanRetrySafely")
              : t("workspace:projectCreationCancelled")
            : describeErrorMessage(error, t("workspace:anErrorOccurredWhileAddingTheProject")),
        );
        setProvisionProgress(null);
        setSubmitting(false);
      },
    );
  };

  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void submit();
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      dialogGeneration.current += 1;
      submitAbortRef.current?.abort();
    }
    props.onOpenChange(open);
  };

  // The space is created right away (same command the sidebar uses) and picked
  // as the destination, so one Create click ships the project into it.
  const handleCreateSpace = async (value: SpaceEditorValue) => {
    const api = readNativeApi();
    if (!api) throw new Error("The app server is unavailable.");
    const icon = toSpaceIconName(value.icon);
    const { spaceId } = await createSpace({ api, name: value.name, icon });
    const createdAt = new Date().toISOString();
    setCreatedSpace({
      id: spaceId,
      name: value.name,
      icon,
      sortOrder: Number.MAX_SAFE_INTEGER,
      createdAt,
      updatedAt: createdAt,
    });
    setSelectedSpaceKey(spaceId);
  };

  const selectedSpace = spaces.find((space) => space.id === selectedSpaceKey) ?? null;
  // Only echo the drop/browse result while the path field still matches it;
  // hand-editing the path afterwards puts the box back in its idle state.
  const pickedFolderName =
    pickedPath !== null && path === pickedPath
      ? (pickedPath.split(/[/\\]/).findLast(Boolean) ?? pickedPath)
      : null;
  const finalClonePath = joinProjectPath(trimmedDestinationParent, trimmedDirectoryName);
  // Electron keeps the drop/browse box until a primary folder is picked; a typed primary
  // switches to the list once another folder joins it. Browser builds list folders as soon
  // as a path is typed, since there is no picker to fall back on.
  const showFolderList =
    folders.length > 0 && (!isElectron || pickedPath === path || additionalFolders.length > 0);

  const computerPicker = (
    <div className="flex flex-wrap items-center gap-1 text-ui text-muted-foreground">
      <span>{source === "github" ? t("git:cloneOnComputer") : "Add a folder on"}</span>
      <ComputerPicker
        computers={computers}
        value={computerId}
        disabled={submitting || isPickingFolder}
        purpose="Project computer"
        onChange={(id) => {
          if (id === computerId) return;
          dialogGeneration.current += 1;
          setComputerId(id);
          setDestinationParent(id === localId ? props.defaultCloneParent : "~/");
          setProvisionProgress(null);
          setPath("");
          setAdditionalFolders([]);
          setPickedPath(null);
          setFormError(null);
          if (!nameEdited) setName("");
        }}
        onManage={
          readExecutionContext()?.controller.capabilities.remoteConnections === true
            ? () => {
                handleOpenChange(false);
                navigate("/settings?section=connections");
              }
            : undefined
        }
      />
    </div>
  );

  return (
    <Dialog open={props.open} onOpenChange={handleOpenChange}>
      <DialogPopup>
        <DialogHeader className="px-5 pt-5">
          <DialogTitle>{t("workspace:createProject")}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-4 px-5">
          <ProjectSourceSegmentedPicker
            className="mt-4"
            value={source}
            disabled={submitting}
            githubAvailable={githubAvailable}
            githubUnavailableReason={githubUnavailableReason}
            onValueChange={(nextSource) => {
              setSource(nextSource);
              setFormError(null);
              setProvisionProgress(null);
              requestAnimationFrame(() =>
                document
                  .getElementById(nextSource === "local" ? pathInputId : repositoryInputId)
                  ?.focus(),
              );
            }}
          />

          {!githubAvailable ? (
            <p role="status" className="text-ui-sm text-muted-foreground">
              {githubUnavailableReason}
            </p>
          ) : null}

          {source === "local" ? (
            <>
              <InputGroup className={PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME}>
                <InputGroupAddon className="w-10 self-stretch border-e border-border ps-0">
                  <FolderIcon
                    className="size-4 text-[var(--color-text-foreground-tertiary)]"
                    aria-hidden="true"
                  />
                </InputGroupAddon>
                <InputGroupInput
                  id={nameInputId}
                  value={name}
                  aria-label="Project name"
                  placeholder="Project name"
                  maxLength={120}
                  disabled={submitting}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameEdited(true);
                  }}
                  onKeyDown={submitOnEnter}
                />
              </InputGroup>
              {computerPicker}
              <FolderPathInput
                key={computerId}
                className={PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME}
                browse={browseFolders}
                id={pathInputId}
                value={path}
                aria-label={t("workspace:projectFolderPath")}
                placeholder={t("workspace:pathToProject")}
                disabled={submitting || isPickingFolder}
                aria-invalid={formError ? true : undefined}
                {...(formError ? { "aria-describedby": errorId } : {})}
                onChange={(next) => {
                  setPath(next);
                  setFormError(null);
                  if (!nameEdited) setName(next.split(/[/\\]/).findLast(Boolean) ?? "");
                }}
                onEnter={submitOnEnter}
              />
              {showFolderList ? (
                <ProjectFolderList
                  folders={folders}
                  disabled={submitting || isPickingFolder}
                  onMakePrimary={makeFolderPrimary}
                  onRemove={removeFolder}
                  addRow={
                    <ProjectFolderAddRow
                      key={computerId}
                      browse={browseFolders}
                      picker={!remote && isElectron}
                      disabled={isPickingFolder || submitting}
                      picking={isPickingFolder}
                      highlighted={isDropTarget}
                      inputId={additionalFolderInputId}
                      onBrowse={() => void handleBrowse("additional")}
                      onAdd={addAdditionalFolder}
                      onInputChange={() => setFormError(null)}
                    />
                  }
                />
              ) : (
                <div className="space-y-2">
                  <span
                    id={sourceFolderLabelId}
                    className={cn("block", dialogFieldLabelClassName, "text-ui text-foreground")}
                  >
                    {t("workspace:sourceFolder")}
                  </span>
                  <div
                    className={cn(
                      "flex flex-col gap-2",
                      isDropTarget && "border-[color:var(--color-border-focus)] bg-foreground/6",
                    )}
                  >
                    <button
                      type="button"
                      aria-labelledby={sourceFolderLabelId}
                      disabled={!selectedComputer?.available || isPickingFolder || submitting}
                      className={cn(
                        "flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border px-3.5 text-start text-ui text-[var(--color-text-foreground)] transition-colors outline-none hover:bg-foreground/4 focus-visible:border-[color:var(--color-border-heavy)] disabled:opacity-50",
                        isDropTarget && "border-[color:var(--color-border-focus)] bg-foreground/6",
                      )}
                      onClick={() => void handleBrowse()}
                    >
                      <FolderAddIcon className="size-4.5" aria-hidden="true" />
                      {isPickingFolder ? (
                        t("workspace:openingTheFolderPicker")
                      ) : pickedFolderName ? (
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{pickedFolderName}</span>
                          <span
                            className="truncate text-ui-xs text-[var(--color-text-foreground-tertiary)]"
                            title={pickedPath ?? undefined}
                          >
                            {pickedPath}
                          </span>
                        </span>
                      ) : (
                        t("workspace:addFolder")
                      )}
                    </button>
                    {!selectedComputer?.available ? (
                      <p role="status" className="text-ui-sm text-muted-foreground">
                        This computer is unavailable. Reconnect or choose another computer.
                      </p>
                    ) : null}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {computerPicker}
              {remote ? (
                <p className="text-ui-sm text-muted-foreground">
                  {t("git:cloneUsesSelectedComputer")}
                </p>
              ) : null}
              <CreateGitHubProjectFields
                browse={browseFolders}
                repositoryInputId={repositoryInputId}
                destinationParentInputId={destinationParentInputId}
                directoryNameInputId={directoryNameInputId}
                errorId={errorId}
                repositoryInput={repositoryInput}
                destinationParent={destinationParent}
                directoryName={directoryName}
                finalClonePath={finalClonePath}
                formError={formError}
                provisionProgress={provisionProgress}
                isPickingFolder={isPickingFolder}
                submitting={submitting}
                onRepositoryChange={(nextInput) => {
                  setRepositoryInput(nextInput);
                  const nextRepository = parseGitHubRepositoryInput(nextInput);
                  if (nextRepository && !directoryNameEditedRef.current) {
                    setDirectoryName(nextRepository.split("/").at(-1) ?? "");
                  }
                  setFormError(null);
                }}
                onDestinationParentChange={(nextParent) => {
                  setDestinationParent(nextParent);
                  setFormError(null);
                }}
                onDirectoryNameChange={(nextName) => {
                  setDirectoryName(nextName);
                  directoryNameEditedRef.current = true;
                  setFormError(null);
                }}
                onBrowse={() => void handleBrowse()}
                onSubmitKeyDown={submitOnEnter}
              />
            </>
          )}

          {props.spacesEnabled ? (
            <div className="space-y-2">
              <span
                id={spaceLabelId}
                className={cn("block", dialogFieldLabelClassName, "text-ui text-foreground")}
              >
                {t("common:space")}
              </span>
              <div className="flex items-center gap-2">
                <Select
                  value={selectedSpaceKey}
                  onValueChange={(next) => {
                    if (typeof next === "string") setSelectedSpaceKey(next);
                  }}
                >
                  <SelectTrigger
                    aria-labelledby={spaceLabelId}
                    className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "min-w-0 flex-1")}
                  >
                    <SelectValue>
                      <span className="flex items-center gap-2">
                        <SpaceIcon
                          icon={selectedSpace?.icon ?? voidSpace.icon}
                          className="size-3.5"
                        />
                        {selectedSpace?.name ?? voidSpace.name}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <ComposerPickerSelectPopup align="start">
                    <SelectItem value={VOID_SPACE_KEY}>
                      <span className="flex items-center gap-2">
                        <SpaceIcon icon={voidSpace.icon} className="size-3.5" />
                        {voidSpace.name}
                      </span>
                    </SelectItem>
                    {spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        <span className="flex items-center gap-2">
                          <SpaceIcon icon={space.icon} className="size-3.5" />
                          {space.name}
                        </span>
                      </SelectItem>
                    ))}
                  </ComposerPickerSelectPopup>
                </Select>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t("workspace:newSpace")}
                  disabled={submitting}
                  className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "w-9 shrink-0 sm:h-9")}
                  onClick={() => setSpaceEditorOpen(true)}
                >
                  <CentralIcon name="plus-medium" className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ) : null}

          {formError ? (
            <div id={errorId} role="alert" className="space-y-1">
              <p className="text-ui-xs text-destructive">{formError}</p>
              {formErrorMeaning ? (
                <p className="text-ui-xs text-[var(--color-text-foreground-tertiary)]">
                  {formErrorMeaning}
                </p>
              ) : null}
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter className="px-5 pb-5">
          <Button
            variant="ghost"
            shape="capsule"
            className={dialogCapsuleSecondaryButtonClassName}
            onClick={() => handleOpenChange(false)}
            disabled={submitting && source === "local"}
          >
            {submitting && source === "github"
              ? t("workspace:cancelClone")
              : t("common:form_cancel")}
          </Button>
          <Button
            id={submitButtonId}
            variant="prominent"
            className={dialogCapsulePrimaryButtonClassName}
            onClick={() => void submit()}
            disabled={submitting}
          >
            {submitting
              ? source === "github"
                ? t("workspace:cloning")
                : t("workspace:creating")
              : source === "github"
                ? t("workspace:cloneAndAdd")
                : t("workspace:createProject")}
          </Button>
        </DialogFooter>
        <SpaceEditorDialog
          open={Boolean(props.spacesEnabled && spaceEditorOpen)}
          mode="create"
          existingNames={[...spaces.map((space) => space.name), voidSpace.name]}
          onOpenChange={setSpaceEditorOpen}
          onSubmit={handleCreateSpace}
        />
      </DialogPopup>
    </Dialog>
  );
}
