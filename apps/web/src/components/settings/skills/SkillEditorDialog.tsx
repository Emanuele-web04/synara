// FILE: SkillEditorDialog.tsx
// Purpose: Create a new portable/project skill or edit an existing SKILL.md.
// Layer: Settings UI components

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { SkillScope } from "@synara/contracts";

import { skillContentQueryOptions } from "~/lib/skillsReactQuery";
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

export function SkillEditorDialog(props: {
  readonly mode: "create" | "edit";
  readonly open: boolean;
  readonly entry: SkillManagerEntry | null;
  readonly scope: SkillScope;
  readonly cwd: string | null;
  readonly projectName: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreate: (input: {
    name: string;
    description: string;
    instructions: string;
  }) => Promise<void>;
  readonly onSave: (input: { contents: string; expectedVersion: string }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  // Keep the version the user edited, even if the query refreshes before Save.
  const [draft, setDraft] = useState<{ contents: string; expectedVersion: string } | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const path = props.entry?.actionCopy?.path ?? props.entry?.primaryCopy?.path ?? null;
  const contentQuery = useQuery(
    skillContentQueryOptions({
      cwd: props.cwd,
      path,
      enabled: props.open && props.mode === "edit",
    }),
  );

  const isEdit = props.mode === "edit";
  const validationError = isEdit
    ? null
    : (validateSkillName(name) ?? validateSkillDescription(description));
  const error = (showValidation && validationError) || saveError;
  const contents = draft?.contents ?? contentQuery.data?.contents ?? "";
  const canSubmit =
    !saving &&
    (isEdit
      ? draft !== null && contents.trim().length > 0
      : name.trim().length > 0 && description.trim().length > 0);

  const targetLabel =
    props.scope === "project"
      ? (props.projectName ?? t("settings:skillsManager_scopeProject"))
      : t("settings:skillsManager_scopeComputer");

  const submit = async () => {
    if (!canSubmit) return;
    setShowValidation(true);
    setSaveError(null);
    if (validationError) return;
    setSaving(true);
    try {
      if (isEdit) {
        if (draft) await props.onSave(draft);
      } else {
        await props.onCreate({ name: name.trim(), description: description.trim(), instructions });
      }
      props.onOpenChange(false);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : t("settings:skillsManager_saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!saving) props.onOpenChange(open);
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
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

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-ui-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          {isEdit ? (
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
              <p className="text-ui-sm text-muted-foreground">
                {t("settings:skillsManager_previewHint")}
              </p>
              <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-[var(--color-background-elevated-primary-opaque)] p-3 font-mono text-ui-sm whitespace-pre-wrap">
                {skillContentFor({
                  name: name || "skill-name",
                  description: description || "…",
                  instructions,
                })}
              </pre>
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={saving}>
            {t("common:form_cancel")}
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {saving ? t("settings:skillsManager_saving") : t("settings:skillsManager_save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
