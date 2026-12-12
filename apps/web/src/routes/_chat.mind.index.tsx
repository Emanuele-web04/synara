import {
  MIND_MEMORY_TEXT_MAX_CHARS,
  MIND_PROFILE_TEXT_MAX_CHARS,
  MIND_RECALL_QUERY_MAX_CHARS,
  PROVIDER_DISPLAY_NAMES,
  ProjectId,
  type MindListResult,
  type MindMemory,
  type MindMemoryType,
  type MindProfile,
  type MindRememberInput,
} from "@synara/contracts";
import { pluralize } from "@synara/shared/text";
import { type VariantProps } from "class-variance-authority";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import {
  CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_PADDING_X_CLASS,
} from "~/components/chat/chatHeaderControls";
import { CHAT_BACKGROUND_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { SidebarHeaderNavigationControls } from "~/components/SidebarHeaderNavigationControls";
import { Alert, AlertDescription } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Badge, badgeVariants } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import { SearchInput } from "~/components/ui/search-input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { useTranslation } from "~/i18n";
import { CentralIcon } from "~/lib/central-icons";
import {
  MIND_HISTORY_NOTE,
  countStaleMindMemories,
  formatMindCountLabel,
  formatMindDigestSuffix,
  formatMindWeightLabel,
  formatMindHistoryActorLabel,
  formatMindHistoryOpLabel,
  groupMindMemoriesByDay,
  optimisticAffirmWeight,
  optimisticForgetCount,
  sortMindMemories,
} from "~/lib/mindList";
import { MIND_LIST_QUERY_ROOT, mindListQueryKey } from "~/lib/mindListQuery";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { formatRelativeTime } from "~/lib/relativeTime";
import { pinActionLabel, PinStatusIcon } from "~/lib/pin";
import { cn } from "~/lib/utils";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { serverAuthSessionQueryOptions } from "~/lib/serverReactQuery";
import { canAccessMind } from "~/lib/mindAccess";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";

export const Route = createFileRoute("/_chat/mind/")({
  component: MindRouteView,
});

const mindQueryKey = MIND_LIST_QUERY_ROOT;

/** Matches WorkspaceSearchPalette's cadence: fast enough to feel live. */
const MIND_SEARCH_DEBOUNCE_MS = 100;

const EMPTY_MIND_LIST: MindListResult = { memories: [], count: 0, cap: 0 };

/** Quiet color coding for the four memory types, from the shared badge variants. */
type MindBadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;
const MIND_TYPE_BADGE_VARIANT = {
  decision: "info",
  procedural: "secondary",
  semantic: "outline",
  episodic: "warning",
} satisfies Record<MindMemoryType, MindBadgeVariant>;

/** Legacy backfills also have user provenance, so only name known agent sources. */
function provenanceLabel(provenance: MindMemory["provenance"]): string | null {
  if (provenance.kind === "user") return null;
  return `Saved by ${PROVIDER_DISPLAY_NAMES[provenance.provider]}`;
}

function MindMemoryEditor({
  memory,
  disabled,
  onSave,
  onClose,
}: {
  readonly memory?: MindMemory;
  readonly disabled?: boolean;
  readonly onSave: (input: MindRememberInput) => Promise<MindMemory | void>;
  readonly onClose: () => void;
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [draftText, setDraftText] = useState(memory?.text ?? "");
  const [draftType, setDraftType] = useState<MindMemoryType>(memory?.type ?? "semantic");
  return (
    <span className="flex flex-col gap-1.5 py-0.5">
      <textarea
        aria-label={memory ? "Edit memory text" : "New memory text"}
        autoFocus
        readOnly={isSaving}
        value={draftText}
        onChange={(event) => setDraftText(event.target.value)}
        rows={3}
        maxLength={MIND_MEMORY_TEXT_MAX_CHARS}
        // Inline style: the global `textarea { font-family: mono }` reset in
        // index.css is unlayered, so no utility class can beat it.
        style={{ fontFamily: "var(--font-ui-family)" }}
        className="w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-ui text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <span className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label={memory ? "Edit memory type" : "New memory type"}
          disabled={isSaving}
          value={draftType}
          onChange={(event) =>
            // SAFETY: the select only offers the four MindMemoryType options
            // below, so the submitted value is always a valid memory type.
            setDraftType(event.target.value as MindMemoryType)
          }
          className="rounded-md border border-input bg-background px-1.5 py-1 text-ui-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <option value="semantic">semantic</option>
          <option value="episodic">episodic</option>
          <option value="procedural">procedural</option>
          <option value="decision">decision</option>
        </select>
        <Button
          type="button"
          size="sm"
          disabled={disabled || isSaving || !draftText.trim()}
          onClick={async () => {
            setIsSaving(true);
            try {
              await onSave({ text: draftText, type: draftType });
              onClose();
            } catch (error) {
              toastManager.add({
                type: "error",
                title: error instanceof Error ? error.message : "Could not save memory.",
              });
            } finally {
              setIsSaving(false);
            }
          }}
        >
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={isSaving} onClick={onClose}>
          Cancel
        </Button>
      </span>
    </span>
  );
}

/** The row is the only place to review a memory before acting on it. */
function MindListRow({
  memory,
  projectName,
  onAffirm,
  affirmPending,
  onTogglePinned,
  onSaveEdit,
}: {
  readonly memory: MindMemory;
  readonly projectName: string;
  readonly onAffirm: () => void;
  readonly affirmPending: boolean;
  readonly onTogglePinned: () => void;
  readonly onSaveEdit: (input: MindRememberInput) => Promise<MindMemory>;
}) {
  const pinLabel = pinActionLabel("memory", memory.pinned);
  const provenance = provenanceLabel(memory.provenance);
  const [isEditing, setIsEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyQuery = useQuery({
    queryKey: ["mind", "history", memory.memoryId] as const,
    queryFn: () =>
      ensureNativeApi().mind.history({
        projectId: memory.projectId,
        memoryId: memory.memoryId,
      }),
    enabled: historyOpen,
    staleTime: 30_000,
  });
  return (
    <div
      className={cn(
        "group flex w-full items-start gap-x-2.5 gap-y-1 rounded-md px-2 py-2.5 text-left @max-lg:flex-wrap",
        ELEVATED_HOVER_SURFACE_CLASS_NAME,
      )}
    >
      <span className="mt-0.5 flex shrink-0">
        <Badge size="sm" variant={MIND_TYPE_BADGE_VARIANT[memory.type]} className="capitalize">
          {memory.type}
        </Badge>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 @max-lg:order-first @max-lg:basis-full">
        {isEditing ? (
          <MindMemoryEditor
            memory={memory}
            onSave={onSaveEdit}
            onClose={() => setIsEditing(false)}
          />
        ) : (
          <>
            <span className="whitespace-pre-wrap wrap-anywhere text-ui text-foreground">
              {memory.text}
            </span>
            <span className="wrap-anywhere text-ui-xs text-muted-foreground">
              {projectName} · {formatRelativeTime(memory.createdAt)} ·{" "}
              {formatMindWeightLabel(memory.weight)}
              {provenance ? ` · ${provenance}` : ""}
              {memory.accessCount > 0
                ? ` · ${memory.accessCount} ${pluralize(memory.accessCount, "confirmation", "confirmations")}`
                : ""}
              {memory.pinned ? " · pinned" : ""}
            </span>
            <span className="flex items-center gap-1">
              <button
                type="button"
                aria-label={historyOpen ? "Hide history" : "Show history"}
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((open) => !open)}
                className="w-fit rounded text-ui-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
              >
                History
              </button>
            </span>
            <DisclosureRegion open={historyOpen}>
              <span className="flex flex-col gap-0.5 py-1 text-ui-xs text-muted-foreground">
                <span>{MIND_HISTORY_NOTE}</span>
                {historyQuery.isLoading ? (
                  <span>Loading history…</span>
                ) : historyQuery.isError ? (
                  <span>
                    {historyQuery.error instanceof Error
                      ? historyQuery.error.message
                      : "Failed to load history."}{" "}
                    <button
                      type="button"
                      onClick={() => void historyQuery.refetch()}
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      Retry
                    </button>
                  </span>
                ) : (
                  <span className="whitespace-pre-line">
                    {(historyQuery.data?.entries ?? [])
                      .map(
                        (entry) =>
                          `${formatMindHistoryOpLabel(entry.op)} · ${formatMindHistoryActorLabel(entry.actor)} · ${formatRelativeTime(entry.createdAt)}`,
                      )
                      .join("\n")}
                  </span>
                )}
              </span>
            </DisclosureRegion>
          </>
        )}
      </span>
      {/* Trailing actions hide while editing: Save/Cancel own the row then. */}
      {isEditing ? null : (
        <>
          <button
            type="button"
            aria-label="Still true"
            title="Still true"
            disabled={affirmPending}
            onClick={onAffirm}
            className="ml-auto shrink-0 self-center rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground @max-lg:p-1.5"
          >
            <CentralIcon name="checkmark-1-small" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Edit memory"
            title="Edit"
            onClick={() => setIsEditing(true)}
            className="shrink-0 self-center rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground @max-lg:p-1.5"
          >
            <CentralIcon name="pencil" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={pinLabel}
            title={pinLabel}
            onClick={onTogglePinned}
            className="shrink-0 self-center rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground @max-lg:p-1.5"
          >
            <PinStatusIcon pinned={memory.pinned} className="size-3.5" />
          </button>
          <AlertDialogTrigger
            payload={memory}
            aria-label="Delete memory"
            title="Delete"
            className="shrink-0 self-center rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 @max-lg:p-1.5 pointer-coarse:opacity-100"
          >
            <CentralIcon name="trash-can-simple" className="size-3.5" />
          </AlertDialogTrigger>
        </>
      )}
    </div>
  );
}

function ProfileEditor({
  projectId,
  projectName,
}: {
  projectId: ProjectId | null;
  projectName?: string | undefined;
}) {
  const queryClient = useQueryClient();
  const shared = projectId === null;
  const profileQueryKey = ["mind", "profile", projectId] as const;
  const profileQuery = useQuery({
    queryKey: profileQueryKey,
    queryFn: () => ensureNativeApi().mind.profileGet({ projectId }),
    refetchOnWindowFocus: "always",
  });
  const saved: MindProfile | null = profileQuery.data ?? null;
  // Follow saved changes from other windows until this field is edited locally.
  const [pendingText, setDraftText] = useState<string>();
  const [pendingOptIn, setOptedIn] = useState<boolean>();
  const draftText = pendingText ?? saved?.text ?? "";
  const optedIn = pendingOptIn ?? saved?.optedIn ?? false;

  const saveMutation = useMutation({
    mutationFn: (input: { readonly text: string; readonly optedIn: boolean }) =>
      ensureNativeApi().mind.profileSet({
        projectId,
        text: input.text,
        optedIn: input.optedIn,
      }),
    onMutate: () => queryClient.cancelQueries({ queryKey: profileQueryKey }),
    onSuccess: (profile, input) => {
      queryClient.setQueryData(profileQueryKey, profile);
      // Preserve edits made while the request was in flight.
      setDraftText((text) => (text === input.text ? undefined : text));
      setOptedIn((value) => (value === input.optedIn ? undefined : value));
      toastManager.add({ type: "success", title: "Profile saved" });
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: profileQueryKey });
      toastManager.add({ type: "error", title: error.message });
    },
  });

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-ui-sm font-medium text-foreground">
          {shared ? "Shared profile" : `Project profile · ${projectName ?? "Unknown project"}`}
        </h2>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-ui-xs text-muted-foreground">
          <Switch checked={optedIn} onCheckedChange={setOptedIn} />
          {shared ? "Share across projects" : "Include in recalls"}
        </label>
      </div>
      <p className="text-ui-xs text-muted-foreground">
        {shared
          ? "Only include preferences you want agents in every memory-enabled project on this server to see. Save to apply changes."
          : "Only agents in this project can recall this profile."}
      </p>
      {profileQuery.isLoading ? (
        <span className="text-ui-xs text-muted-foreground">Loading profile…</span>
      ) : profileQuery.isError ? (
        <span className="text-ui-xs text-muted-foreground">
          {profileQuery.error instanceof Error
            ? profileQuery.error.message
            : "Failed to load profile."}{" "}
          <button
            type="button"
            onClick={() => void profileQuery.refetch()}
            className="underline underline-offset-2 hover:text-foreground"
          >
            Retry
          </button>
        </span>
      ) : (
        <>
          <Textarea
            aria-label={shared ? "Shared profile text" : "Project profile text"}
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            rows={3}
            maxLength={MIND_PROFILE_TEXT_MAX_CHARS}
            placeholder={
              shared
                ? "E.g. Prefer concise answers and small diffs."
                : "E.g. Uses bun, deploys on Fridays."
            }
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={saveMutation.isPending || profileQuery.isFetching}
              onClick={() => saveMutation.mutate({ text: draftText, optedIn })}
            >
              {shared ? "Save shared profile" : "Save profile"}
            </Button>
            {saved ? (
              <span className="truncate text-ui-xs text-muted-foreground">
                Updated {formatRelativeTime(saved.updatedAt)}
                {saved.optedIn ? " · included in recalls" : " · not included"}
              </span>
            ) : (
              <span className="text-ui-xs text-muted-foreground">No profile saved yet.</span>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** A project change remounts both editors, so drafts cannot cross projects. */
function MindProjectControls({
  projectId,
  projectName,
}: {
  readonly projectId: ProjectId;
  readonly projectName: string | undefined;
}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const projectSettingsQueryKey = ["mind", "project-settings", projectId] as const;
  const projectSettings = useQuery({
    queryKey: projectSettingsQueryKey,
    queryFn: () => ensureNativeApi().mind.projectSettingsGet({ projectId }),
  });
  const saveProjectSettings = useMutation({
    mutationFn: (enabled: boolean) =>
      ensureNativeApi().mind.projectSettingsSet({ projectId, enabled }),
    onMutate: () => queryClient.cancelQueries({ queryKey: projectSettingsQueryKey }),
    onSuccess: (settings) => queryClient.setQueryData(projectSettingsQueryKey, settings),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: projectSettingsQueryKey });
      toastManager.add({ type: "error", title: t("common:mind_projectMemorySaveFailed") });
    },
  });
  const [adding, setAdding] = useState(false);
  const canAdd =
    projectSettings.isSuccess && projectSettings.data.enabled && !saveProjectSettings.isPending;
  const addMemory = useMutation({
    mutationFn: (input: MindRememberInput) => ensureNativeApi().mind.add({ ...input, projectId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["mind", "search"] });
      toastManager.add({ type: "success", title: "Memory added" });
    },
  });
  const profileCard = (
    <section
      aria-label="Project profile"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-3"
    >
      <label className="flex items-center justify-between gap-2 text-ui-sm">
        {t("common:mind_projectMemory")}
        <Switch
          checked={projectSettings.data?.enabled ?? false}
          disabled={!projectSettings.isSuccess || saveProjectSettings.isPending}
          onCheckedChange={(enabled) => saveProjectSettings.mutate(enabled)}
        />
      </label>
      {projectSettings.isError ? (
        <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
          {t("common:mind_projectMemoryLoadFailed")}
          <Button variant="ghost" size="sm" onClick={() => void projectSettings.refetch()}>
            {t("common:common_retry")}
          </Button>
        </div>
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          {t("common:mind_projectMemoryDescription")}
        </p>
      )}
      <ProfileEditor projectId={projectId} projectName={projectName} />
    </section>
  );

  if (projectName === undefined) return profileCard;
  return (
    <>
      {profileCard}
      {adding ? (
        <section className="flex flex-col gap-2">
          <h2 className="wrap-anywhere text-ui-sm font-medium">Add memory to {projectName}</h2>
          <MindMemoryEditor
            disabled={!canAdd}
            onSave={addMemory.mutateAsync}
            onClose={() => setAdding(false)}
          />
        </section>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!canAdd}
          onClick={() => setAdding(true)}
        >
          Add memory
        </Button>
      )}
    </>
  );
}

function MindRouteView() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const desktopTopBarTrafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const desktopTopBarWindowControlsGutterClassName =
    useDesktopTopBarWindowControlsGutterClassName();
  const projects = useStore((state) => state.projects);
  const mindAccessQuery = useQuery({
    ...serverAuthSessionQueryOptions(),
    select: canAccessMind,
  });
  const mindAvailable = mindAccessQuery.isSuccess && mindAccessQuery.data;
  const [search, setSearch] = useState("");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const trimmedSearch = search.trim().slice(0, MIND_RECALL_QUERY_MAX_CHARS);
  const [debouncedSearch] = useDebouncedValue(trimmedSearch, { wait: MIND_SEARCH_DEBOUNCE_MS });
  const searchActive = debouncedSearch.length > 0;

  // One cache entry per scope: null shares the sidebar badge's global page,
  // a selected project fetches its own per-project page (the global page is
  // capped across projects, so filtering it could hide the project's rows).
  const mindQuery = useQuery({
    queryKey: mindListQueryKey(projectFilter),
    enabled: mindAvailable && !searchActive,
    queryFn: () =>
      ensureNativeApi().mind.list(
        projectFilter === null ? {} : { projectId: ProjectId.makeUnsafe(projectFilter) },
      ),
    // Matches the sidebar Mind badge and provider catalog queries: fresh
    // enough to feel live, cached enough to survive route remounts.
    // Polls the bounded page while open so agent saves appear without refresh.
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  const data = mindQuery.data ?? EMPTY_MIND_LIST;

  // Server-side FTS over every stored row — the bounded list page is capped,
  // so matches it never loaded would stay undiscoverable to local filtering.
  // Scope rides the project chip; keepPreviousData holds the last result set
  // while the next keystroke's query is in flight.
  const searchQuery = useQuery({
    queryKey: ["mind", "search", projectFilter ?? "", debouncedSearch] as const,
    queryFn: () =>
      projectFilter === null
        ? ensureNativeApi().mind.search({ query: debouncedSearch })
        : ensureNativeApi().mind.search({
            query: debouncedSearch,
            projectId: ProjectId.makeUnsafe(projectFilter),
          }),
    enabled: mindAvailable && searchActive,
    staleTime: 15_000,
    refetchInterval: 30_000,
    // Hold prior results across keystrokes but never across project scopes —
    // placeholder rows from project A must not render under project B's chip.
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === (projectFilter ?? "") ? previousData : undefined,
  });

  // Optimistic removal: the row disappears immediately; the server's forget is
  // idempotent, so the invalidate-on-settle only converges the count/cap meta.
  // While the page is truncated the count is the true total and stays put —
  // the refetch converges it (see optimisticForgetCount). The write fans out
  // to every cached list scope (global plus selected projects).
  const forgetMutation = useMutation({
    mutationFn: (memory: MindMemory) =>
      ensureNativeApi().mind.forget({ projectId: memory.projectId, memoryId: memory.memoryId }),
    onMutate: async (memory) => {
      await queryClient.cancelQueries({ queryKey: mindQueryKey });
      // The optimistic write fans out to every cached list scope.
      queryClient.setQueriesData<MindListResult>({ queryKey: mindQueryKey }, (prev) =>
        prev?.memories.some((item) => item.memoryId === memory.memoryId)
          ? {
              memories: prev.memories.filter((item) => item.memoryId !== memory.memoryId),
              count: optimisticForgetCount({ count: prev.count, shown: prev.memories.length }),
              cap: prev.cap,
            }
          : prev,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      // A forgotten row must leave any cached search page too.
      void queryClient.invalidateQueries({ queryKey: ["mind", "search"] });
      toastManager.add({ type: "success", title: "Memory forgotten" });
    },
    onError: (error) => {
      // The optimistic write only touched the cache — invalidating refetches
      // the server's truth for every scope.
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      toastManager.add({ type: "error", title: error.message });
    },
  });

  // Optimistic affirm ("still true"), same rollback shape as pin: the weight
  // bumps eagerly and the invalidate-on-settle refetch converges it.
  const affirmMutation = useMutation({
    mutationFn: (memory: MindMemory) =>
      ensureNativeApi().mind.affirm({ projectId: memory.projectId, memoryId: memory.memoryId }),
    onMutate: async (memory) => {
      await queryClient.cancelQueries({ queryKey: mindQueryKey });
      queryClient.setQueriesData<MindListResult>({ queryKey: mindQueryKey }, (prev) =>
        prev
          ? {
              ...prev,
              memories: prev.memories.map((item) =>
                item.memoryId === memory.memoryId
                  ? {
                      ...item,
                      weight: optimisticAffirmWeight(item.weight),
                      accessCount: item.accessCount + 1,
                    }
                  : item,
              ),
            }
          : prev,
      );
    },
    onSuccess: (_data, memory) => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      // An affirmed row's weight/recall also render inside search results.
      void queryClient.invalidateQueries({ queryKey: ["mind", "search"] });
      void queryClient.invalidateQueries({ queryKey: ["mind", "history", memory.memoryId] });
      toastManager.add({ type: "success", title: "Memory affirmed" });
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      toastManager.add({ type: "error", title: error.message });
    },
  });
  // Keep the draft in its editor until the server accepts it.
  const updateMutation = useMutation({
    mutationFn: (input: {
      readonly memory: MindMemory;
      readonly text: string;
      readonly type: MindMemoryType;
    }) =>
      ensureNativeApi().mind.update({
        projectId: input.memory.projectId,
        memoryId: input.memory.memoryId,
        text: input.text,
        type: input.type,
      }),
    onSuccess: (saved, input) => {
      queryClient.setQueriesData<MindListResult>({ queryKey: mindQueryKey }, (prev) =>
        prev
          ? {
              ...prev,
              memories: prev.memories.map((item) =>
                item.memoryId === saved.memoryId ? saved : item,
              ),
            }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      // An edited row's text may enter or leave cached search pages.
      void queryClient.invalidateQueries({ queryKey: ["mind", "search"] });
      void queryClient.invalidateQueries({ queryKey: ["mind", "history", input.memory.memoryId] });
      toastManager.add({ type: "success", title: "Saved" });
    },
  });
  // Optimistic pin flip, same rollback shape as forget.
  const setPinnedMutation = useMutation({
    mutationFn: (input: { readonly memory: MindMemory; readonly pinned: boolean }) =>
      ensureNativeApi().mind.setPinned({
        projectId: input.memory.projectId,
        memoryId: input.memory.memoryId,
        pinned: input.pinned,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: mindQueryKey });
      queryClient.setQueriesData<MindListResult>({ queryKey: mindQueryKey }, (prev) =>
        prev
          ? {
              ...prev,
              memories: prev.memories.map((item) =>
                item.memoryId === input.memory.memoryId ? { ...item, pinned: input.pinned } : item,
              ),
            }
          : prev,
      );
    },
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["mind", "history", input.memory.memoryId] });
      // A pin change reorders rows inside search results too.
      void queryClient.invalidateQueries({ queryKey: ["mind", "search"] });
      toastManager.add({
        type: "success",
        title: input.pinned ? "Memory pinned" : "Memory unpinned",
      });
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: mindQueryKey });
      toastManager.add({ type: "error", title: error.message });
    },
  });

  const projectNamesById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  // Filter chips come from the project store, not the memory page: a project
  // with zero memories must still be selectable or its profile card can never
  // be reached. Memory rows referencing projects missing from the store merge
  // in as orphans so their chips keep working.
  const visibleProjects = useMemo(() => {
    const byId = new Map(projects.map((project) => [project.id, project.name]));
    for (const memory of data.memories) {
      if (!byId.has(memory.projectId)) byId.set(memory.projectId, "Unknown project");
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }));
  }, [projects, data.memories]);
  // The profile card edits exactly one project: the chip-selected one, or the
  // only project in the project store when no filter is set.
  const profileProjectId =
    projectFilter !== null
      ? ProjectId.makeUnsafe(projectFilter)
      : projects.length === 1 && projects[0] !== undefined
        ? ProjectId.makeUnsafe(projects[0].id)
        : null;
  const pinnedCount = useMemo(
    () => data.memories.filter((memory) => memory.pinned).length,
    [data.memories],
  );

  // The server already returns weight-desc; re-sort so optimistic pin/weight edits
  // and any out-of-order cache merges keep the same order the server would send.
  const sortedMemories = useMemo(() => sortMindMemories(data.memories), [data.memories]);
  const filteredMemories = useMemo(() => {
    // Search is server-side FTS on memory text; results arrive project-scoped
    // and weight-desc. Outside search the list query itself is scoped by the
    // selected chip, so the page needs no local filter.
    if (searchActive) {
      return sortMindMemories(searchQuery.data?.memories ?? []);
    }
    return sortedMemories;
  }, [searchActive, searchQuery.data, sortedMemories]);

  // Day groups for the loaded page: newest day first, weight-desc inside a day.
  const groupedMemories = useMemo(
    () => groupMindMemoriesByDay(filteredMemories),
    [filteredMemories],
  );

  // Digest signals computed client-side from the loaded rows: stale count plus
  // cap pressure, appended to the back-compat meta count line.
  const digestSuffix = useMemo(
    () =>
      formatMindDigestSuffix({
        staleCount: countStaleMindMemories(data.memories),
        count: data.count,
        // The global count spans projects, so the per-project cap is only a
        // meaningful denominator once a project chip scopes the list.
        cap: projectFilter === null ? 0 : data.cap,
      }),
    [data.memories, data.count, data.cap, projectFilter],
  );

  if (!mindAvailable) {
    return (
      <div className="p-4 text-ui">
        {mindAccessQuery.isPending ? "Loading…" : "Mind is available only to the workspace owner."}
      </div>
    );
  }

  // Keep the rows outside the dialog render function so opening it does not rerender the list.
  const mindList = (
    <section className="@container flex flex-col gap-2">
      {filteredMemories.length === 0 ? (
        searchActive && searchQuery.isPending ? (
          <div className="px-2 py-4 text-ui-xs text-muted-foreground">Searching…</div>
        ) : searchActive ? (
          <div className="flex flex-col items-start gap-2 px-2 py-4 text-ui-xs text-muted-foreground">
            <span>No memories match — clear search.</span>
            <Button variant="outline" size="sm" onClick={() => setSearch("")}>
              Clear search
            </Button>
          </div>
        ) : (
          <div className="px-2 py-4 text-ui-xs text-muted-foreground">
            {projectFilter === null
              ? "No memories yet — agents save project memories as they work."
              : "No memories yet for this project."}
          </div>
        )
      ) : (
        <div className="flex flex-col">
          {groupedMemories.map((group, index) => (
            <div key={group.key} className="flex flex-col">
              <h2
                className={cn(
                  "px-2 pb-1 text-ui-xs font-medium text-muted-foreground",
                  index > 0 && "pt-3",
                )}
              >
                {group.label}
              </h2>
              {group.memories.map((memory) => (
                <MindListRow
                  key={memory.memoryId}
                  memory={memory}
                  projectName={projectNamesById.get(memory.projectId) ?? "Unknown project"}
                  affirmPending={affirmMutation.isPending}
                  onAffirm={() => affirmMutation.mutate(memory)}
                  onTogglePinned={() =>
                    setPinnedMutation.mutate({ memory, pinned: !memory.pinned })
                  }
                  onSaveEdit={(input) =>
                    updateMutation.mutateAsync({ memory, text: input.text, type: input.type })
                  }
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <RouteInsetSurface>
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          CHAT_BACKGROUND_CLASS_NAME,
        )}
      >
        <header
          className={cn(
            CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
            CHAT_SURFACE_HEADER_PADDING_X_CLASS,
            "drag-region",
            desktopTopBarTrafficLightGutterClassName,
            desktopTopBarWindowControlsGutterClassName,
          )}
        >
          <div className={cn("flex items-center gap-2 sm:gap-3", CHAT_SURFACE_HEADER_HEIGHT_CLASS)}>
            <SidebarHeaderNavigationControls />
            <div className="min-w-0 flex-1" />
            <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
              <SearchInput
                maxLength={MIND_RECALL_QUERY_MAX_CHARS}
                aria-label="Search memories"
                placeholder="Search memories"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="w-56"
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => void (debouncedSearch ? searchQuery : mindQuery).refetch()}
              >
                <CentralIcon name="arrow-rotate-clockwise" className="size-4" />
              </Button>
            </div>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 pb-12 pt-8">
            <h1 className="px-2 font-heading text-2xl font-semibold tracking-tight text-foreground">
              Mind
            </h1>
            <details className="rounded-lg border border-border bg-card px-3 py-3">
              <summary className="cursor-pointer text-ui-sm font-medium">
                Shared preferences across projects
              </summary>
              <div className="mt-3 flex flex-col gap-2">
                <ProfileEditor projectId={null} />
              </div>
            </details>
            {profileProjectId !== null ? (
              <MindProjectControls
                key={profileProjectId}
                projectId={profileProjectId}
                projectName={projectNamesById.get(profileProjectId)}
              />
            ) : projects.length > 1 ? (
              <p className="px-2 text-ui-xs text-muted-foreground">
                Select a project to add a memory or edit its profile.
              </p>
            ) : null}
            {data.memories.length > 0 || searchActive || visibleProjects.length > 1 ? (
              <div className="flex flex-col gap-2 px-2">
                {data.memories.length > 0 || searchActive ? (
                  <p className="text-ui-xs text-muted-foreground">
                    {searchActive
                      ? searchQuery.data === undefined
                        ? "Searching…"
                        : `${searchQuery.data.count} ${pluralize(searchQuery.data.count, "match", "matches")}`
                      : `${formatMindCountLabel({
                          shown: data.memories.length,
                          total: data.count,
                          pinnedCount,
                        })}${digestSuffix}`}
                  </p>
                ) : null}
                {visibleProjects.length > 1 ? (
                  <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by project">
                    <Button
                      type="button"
                      size="chip"
                      variant="ghost"
                      data-pressed={projectFilter === null}
                      aria-pressed={projectFilter === null}
                      onClick={() => setProjectFilter(null)}
                    >
                      All
                    </Button>
                    {visibleProjects.map((project) => (
                      <Button
                        key={project.id}
                        type="button"
                        size="chip"
                        variant="ghost"
                        data-pressed={projectFilter === project.id}
                        aria-pressed={projectFilter === project.id}
                        onClick={() =>
                          setProjectFilter(projectFilter === project.id ? null : project.id)
                        }
                      >
                        {project.name}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {mindQuery.isError && !searchActive ? (
              <Alert variant="error" size="sm" className="text-destructive">
                <AlertDescription>
                  <span>
                    {mindQuery.error instanceof Error
                      ? mindQuery.error.message
                      : "Failed to load memories."}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void mindQuery.refetch()}>
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ) : mindQuery.isLoading && !searchActive ? (
              <div className="py-16 text-center text-ui-sm text-muted-foreground">
                Loading memories...
              </div>
            ) : searchActive && searchQuery.isError ? (
              <Alert variant="error" size="sm" className="text-destructive">
                <AlertDescription>
                  <span>
                    {searchQuery.error instanceof Error
                      ? searchQuery.error.message
                      : "Failed to search memories."}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void searchQuery.refetch()}>
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ) : data.memories.length === 0 && !searchActive ? (
              <div className="flex flex-col items-center gap-1 py-16 text-center">
                <p className="max-w-md text-ui-sm font-medium text-foreground">
                  Mind is Synara's shared memory for your projects. Agents save durable decisions
                  and conventions here and recall them in any provider's session.
                </p>
                <p className="text-ui-xs text-muted-foreground">
                  With project memory on, add a fact here or ask an agent to remember it.
                </p>
              </div>
            ) : (
              <AlertDialog<MindMemory>>
                {({ payload: memory }) => (
                  <>
                    {mindList}
                    {memory ? (
                      <AlertDialogPopup>
                        <AlertDialogHeader className="min-h-0 overflow-y-auto text-left">
                          <AlertDialogTitle>Delete memory?</AlertDialogTitle>
                          <AlertDialogDescription className="wrap-anywhere">
                            {projectNamesById.get(memory.projectId) ?? "Unknown project"} ·{" "}
                            {t("chat:checkpoint_revertConfirmWarning")}
                            <span className="mt-2 block whitespace-pre-wrap text-foreground">
                              {memory.text}
                            </span>
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                            {t("common:form_cancel")}
                          </AlertDialogClose>
                          <AlertDialogClose
                            render={<Button variant="destructive" size="sm" />}
                            onClick={() => forgetMutation.mutate(memory)}
                          >
                            {t("computer:detail_delete")}
                          </AlertDialogClose>
                        </AlertDialogFooter>
                      </AlertDialogPopup>
                    ) : null}
                  </>
                )}
              </AlertDialog>
            )}
          </div>
        </main>
      </div>
    </RouteInsetSurface>
  );
}
