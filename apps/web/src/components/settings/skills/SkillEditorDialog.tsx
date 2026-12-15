// FILE: SkillEditorDialog.tsx
// Purpose: Create a new portable/project skill or edit an existing SKILL.md.
// Layer: Settings UI components

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { SkillProposal, SkillScope } from "@synara/contracts";

import { ensureNativeApi } from "~/nativeApi";
import {
  createSkill,
  skillTargetFor,
  skillContentQueryOptions,
  useSkillSubmission,
} from "~/lib/skillsReactQuery";
import { toastManager } from "~/components/ui/toast";
import { executionSessionStorage } from "~/lib/hosts/executionStorage";
import { SettingsSegmentedControl, SettingsSelectControl } from "../SettingControls";
import { SelectItem } from "~/components/ui/select";
import { CopyTextButton } from "~/components/ui/copyTextButton";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { Skeleton } from "~/components/ui/skeleton";
import { skillContentFor, validateSkillDescription, validateSkillName } from "./skillEditor";
import type { SkillManagerEntry } from "../skillsSettingsModel";
import { useTranslation } from "~/i18n";

const SkillMarkdown = lazy(() => import("./SkillMarkdown"));

type FileDraft = { contents: string; expectedVersion: string };
type SkillDraft = {
  name: string;
  description: string;
  instructions: string;
  draft: FileDraft | null;
};
function recoverDraft(key: string): SkillDraft | null {
  try {
    const value = JSON.parse(executionSessionStorage.getItem(key) ?? "null");
    if (
      typeof value?.name === "string" &&
      typeof value.description === "string" &&
      typeof value.instructions === "string" &&
      (value.draft === null ||
        (typeof value.draft?.contents === "string" &&
          typeof value.draft.expectedVersion === "string" &&
          value.draft.expectedVersion.trim()))
    )
      return value;
  } catch {
    /* Storage can be disabled. Keep the editor usable. */
  }
  return null;
}

export function SkillEditorDialog(props: {
  readonly mode: "create" | "edit";
  readonly open: boolean;
  readonly entry: SkillManagerEntry | null;
  readonly scope: SkillScope;
  readonly cwd: string | null;
  readonly projectName: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly proposal?: { id: string; value: SkillProposal };
  readonly onCreated?: (name: string) => void;
  readonly onSave?: (input: FileDraft) => Promise<void>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const initial = props.proposal?.value;
  const path = props.entry?.actionCopy?.path ?? null;
  const key =
    "skill-draft:v1:" +
    JSON.stringify([
      props.scope,
      props.scope === "project" ? props.cwd : null,
      props.proposal?.id ?? path,
    ]);
  const [recovered, setRecovered] = useState(() => (props.open ? recoverDraft(key) : null));
  const [name, setName] = useState(recovered?.name ?? initial?.name ?? "");
  const [description, setDescription] = useState(
    recovered?.description ?? initial?.description ?? "",
  );
  const [instructions, setInstructions] = useState(
    recovered?.instructions ?? initial?.instructions ?? "",
  );
  const [draft, setDraft] = useState<FileDraft | null>(recovered?.draft ?? null);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [storageFailed, setStorageFailed] = useState(false);
  const dirty = initial
    ? name !== initial.name ||
      description !== initial.description ||
      instructions !== initial.instructions
    : Boolean(draft || name || description || instructions);
  const [showValidation, setShowValidation] = useState(false);
  const { saving, error: saveError, setError: setSaveError, submit: save } = useSkillSubmission();
  const pendingDraft = useRef<null | (() => void)>(null);
  const persist = useCallback(
    (discard = false) => {
      pendingDraft.current = null;
      try {
        if (dirty && !discard) {
          executionSessionStorage.setItem(
            key,
            JSON.stringify({ name, description, instructions, draft }),
          );
        } else {
          executionSessionStorage.removeItem(key);
        }
        setStorageFailed(false);
        return true;
      } catch {
        setStorageFailed(true);
        return false;
      }
    },
    [key, dirty, name, description, instructions, draft],
  );
  useEffect(() => {
    if (!props.open) return;
    const flush = () => {
      persist();
    };
    pendingDraft.current = flush;
    const timer = window.setTimeout(flush, 300);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", flush);
    };
  }, [props.open, persist]);
  useEffect(
    () => () => {
      pendingDraft.current?.();
    },
    [],
  );
  const close = () => {
    if (!saving && (persist() || !dirty)) props.onOpenChange(false);
  };

  const contentQuery = useQuery(
    skillContentQueryOptions({
      cwd: props.cwd,
      instanceId: props.entry?.actionCopy?.providerInstanceId,
      path,
      enabled: props.open && props.mode === "edit",
    }),
  );

  const isEdit = props.mode === "edit";
  const validationError = isEdit
    ? null
    : (validateSkillName(name) ?? validateSkillDescription(description));
  const newer =
    draft && contentQuery.data && draft.expectedVersion !== contentQuery.data.version
      ? contentQuery.data
      : null;
  const error = (showValidation && validationError) || (!newer && saveError);
  const contents = draft?.contents ?? contentQuery.data?.contents ?? "";
  const canSubmit =
    !saving &&
    (isEdit
      ? draft !== null && !newer && contents.trim().length > 0
      : name.trim().length > 0 && description.trim().length > 0);

  const targetLabel =
    props.scope === "project"
      ? (props.projectName ?? t("settings:skillsManager_scopeProject"))
      : t("settings:skillsManager_scopeComputer");

  const source = isEdit
    ? contents
    : skillContentFor({
        name: name || "skill-name",
        description: description || "…",
        instructions,
      });
  const templates = [
    {
      name: "code-review",
      description: t("settings:skillsManager_reviewDescription"),
      instructions: t("settings:skillsManager_reviewSteps"),
    },
    {
      name: "debug-issue",
      description: t("settings:skillsManager_debugDescription"),
      instructions: t("settings:skillsManager_debugSteps"),
    },
    {
      name: "handoff",
      description: t("settings:skillsManager_handoffDescription"),
      instructions: t("settings:skillsManager_handoffSteps"),
    },
  ];
  const submit = () => {
    if (!canSubmit) return;
    setShowValidation(true);
    if (validationError) return setSaveError(null);
    return save(async () => {
      if (isEdit) {
        if (!draft || !props.onSave) return;
        try {
          await props.onSave(draft);
        } catch (cause) {
          await contentQuery.refetch();
          throw cause;
        }
      } else {
        await createSkill(queryClient, {
          target: skillTargetFor(props.scope, props.cwd, name.trim()),
          contents: source,
        });
        toastManager.add({ type: "success", title: t("settings:skillsManager_created") });
        props.onCreated?.(name.trim());
      }
      persist(true);
      props.onOpenChange(false);
    });
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t("settings:skillsManager_editTitle") : t("settings:skillsManager_newTitle")}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? t("settings:skillsManager_editDescription")
              : t("settings:skillsManager_newDescription")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-ui-sm text-muted-foreground">
            <span>{t("settings:skillsManager_saveTo")}</span>
            <Badge variant="outline" size="sm">
              {targetLabel}
            </Badge>
            {isEdit && props.entry ? (
              <Badge variant="outline" size="sm">
                {props.entry.name}
              </Badge>
            ) : null}
          </div>

          {isEdit && path && (
            <code className="block break-all text-ui-sm text-muted-foreground">{path}</code>
          )}
          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-ui-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <SettingsSegmentedControl
              value={tab}
              onValueChange={setTab}
              ariaLabel={t("settings:skillsManager_editorMode")}
              options={[
                { value: "write", label: "settings:skillsManager_write" },
                { value: "preview", label: "settings:skillsManager_render" },
              ]}
            />
            {!isEdit && !dirty && !initial && (
              <SettingsSelectControl
                value={null}
                valueContent={t("settings:skillsManager_templates")}
                ariaLabel={t("settings:skillsManager_templates")}
                onValueChange={(value) => {
                  const template = templates.find((item) => item.name === value);
                  if (template) {
                    setName(template.name);
                    setDescription(template.description);
                    setInstructions(template.instructions);
                  }
                }}
              >
                {templates.map((template) => (
                  <SelectItem key={template.name} value={template.name}>
                    {template.name}
                  </SelectItem>
                ))}
              </SettingsSelectControl>
            )}
            {dirty && (
              <span role="status" className="text-ui-sm text-muted-foreground">
                {storageFailed
                  ? t("settings:skillsManager_unstored")
                  : recovered
                    ? t("settings:skillsManager_recovered")
                    : t("settings:skillsManager_draftHint")}
              </span>
            )}
            <CopyTextButton text={source} label={t("settings:skillsManager_skillFile")} iconOnly />
          </div>
          {draft && newer && (
            <div className="space-y-2 rounded-lg border p-3 text-ui-sm">
              <p role="status">{t("settings:skillsManager_conflict")}</p>
              <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap break-all">
                {newer.contents}
              </pre>
              <Button
                size="sm"
                variant="outline"
                disabled={saving || contentQuery.isFetching}
                onClick={() => {
                  setDraft({ contents, expectedVersion: newer.version });
                  setSaveError(null);
                  setTab("write");
                }}
              >
                {t("settings:skillsManager_continueDraft")}
              </Button>
            </div>
          )}
          {tab === "preview" ? (
            <Suspense fallback={<Skeleton className="h-48" />}>
              <SkillMarkdown source={source} />
            </Suspense>
          ) : isEdit ? (
            !draft && contentQuery.isLoading ? (
              <Skeleton className="h-72 w-full rounded-xl" />
            ) : !draft && !contentQuery.data ? (
              <p className="text-ui-sm text-destructive">
                {t("settings:skillsManager_detailLoadFailed")}
              </p>
            ) : (
              <div className="space-y-1.5">
                <label className="text-ui font-medium" htmlFor="skill-file-contents">
                  {t("settings:skillsManager_skillFile")}
                </label>
                <Textarea
                  id="skill-file-contents"
                  value={contents}
                  disabled={saving}
                  onChange={(event) => {
                    const expectedVersion = draft?.expectedVersion ?? contentQuery.data?.version;
                    if (expectedVersion)
                      setDraft({ contents: event.target.value, expectedVersion });
                  }}
                  className="min-h-72 font-mono text-ui-sm leading-relaxed"
                  spellCheck={false}
                />
                <p className="text-ui-sm text-muted-foreground">
                  {t("settings:skillsManager_editHint")}
                </p>
              </div>
            )
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="text-ui font-medium" htmlFor="skill-name">
                  {t("settings:skillsManager_nameLabel")}
                </label>
                <Input
                  id="skill-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="code-review"
                  disabled={saving}
                  autoComplete="off"
                />
                <p className="text-ui-sm text-muted-foreground">
                  {t("settings:skillsManager_nameHint")}
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-ui font-medium" htmlFor="skill-description">
                  {t("settings:skillsManager_descriptionLabel")}
                </label>
                <Input
                  id="skill-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder={t("settings:skillsManager_descriptionPlaceholder")}
                  disabled={saving}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-ui font-medium" htmlFor="skill-instructions">
                  {t("settings:skillsManager_instructionsLabel")}
                </label>
                <Textarea
                  id="skill-instructions"
                  disabled={saving}
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                  placeholder={t("settings:skillsManager_instructionsPlaceholder")}
                  className="min-h-40 text-ui leading-relaxed"
                />
              </div>
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          {dirty && (
            <Button
              variant="ghost"
              disabled={saving}
              onClick={async () => {
                if (
                  !(await ensureNativeApi().dialogs.confirm(
                    t("settings:skillsManager_confirmDiscard"),
                  ))
                )
                  return;
                persist(true);
                setDraft(null);
                setName(initial?.name ?? "");
                setDescription(initial?.description ?? "");
                setInstructions(initial?.instructions ?? "");
                setRecovered(null);
                setSaveError(null);
                setShowValidation(false);
                setTab("write");
              }}
            >
              {t("settings:skillsManager_discard")}
            </Button>
          )}
          <Button variant="outline" onClick={close} disabled={saving}>
            {dirty ? t("settings:skillsManager_keep") : t("common:form_cancel")}
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {saving ? t("settings:skillsManager_saving") : t("settings:skillsManager_save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
