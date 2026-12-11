// FILE: MateSheet.tsx
// Purpose: The mate sheet (HoloBot's mates/MateSheet.tsx and MateSheetHost.tsx). The host shows a
//          new mate in steps (NewMateDialog) and the coding team and every edit here. The coding
//          team makes its missing mates at once; a mate's sheet has its mascot (shape and color),
//          name and role, then the same rows as New mate (MateFields.tsx: where it works, its chat
//          engine and its tasks' engine, what it does with new work), the folders it keeps to,
//          its instructions, pinned skills and whether it is pinned. Create sends `mates.create`
//          (a request id per submit, reused when the same submit is retried); edit sends only
//          what changed with `mates.update` and the revision the sheet opened (Reload merges after
//          a conflict); Remove asks first in SynMate's confirmation (matesActions.ts). SynMate
//          keeps its name, role, scope and look.
// Layer: SynMate editor UI
// Exports: MateSheetHost

import {
  MATE_INSTRUCTIONS_MAX_LENGTH,
  MATE_NAME_MAX_LENGTH,
  MATE_PINNED_SKILLS_MAX,
  MATE_ROLE_MAX_LENGTH,
  type Mate,
} from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { resolveSaveAttemptRequestId } from "~/components/chat/group/groupSettingsDialog.logic";
import { buildSettingsSkillGroups } from "~/components/settings/skillsSettingsModel";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { useTranslation } from "~/i18n";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { skillsCatalogQueryOptions } from "~/lib/providerDiscoveryReactQuery";
import { readNativeApi } from "~/nativeApi";
import { useOpenMate } from "~/components/mates/matesNav";
import { askToRemoveMate, useMatesConfirm } from "~/mates/matesActions";
import { useMatesLiveSync, useMatesStore } from "~/mates/matesStore";

import { describeMatesError } from "../matesErrors";
import { MateFace } from "../MateFace";
import { Dialog } from "../kit/Dialog";
import { CapsuleButton, Field, TextField } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";
import { Menu, type MenuEntry } from "../kit/Menu";
import { MatesConfirmDialog } from "../MatesConfirmDialog";
import {
  MATE_EDITOR_CREW_TEMPLATE,
  applyMateTemplate,
  availableMateTemplates,
  blankMateEditorForm,
  mateCreateInput,
  mateEditorFormFromMate,
  mateEditorIssue,
  mateUpdateInput,
  crewCreateInputs,
  findMateTemplate,
  isMateConflictError,
  missingCrewTemplates,
  rebaseMateEditorForm,
  type MateEditorForm,
} from "./mateEditor.logic";
import { useMateEditor, type MateEditorTarget } from "./mateEditorStore";
import {
  AutonomyField,
  MateFieldRows,
  EngineField,
  FoldersField,
  ProjectsField,
} from "./MateFields";
import { MateRules } from "./MateRules";
import { MateTemplateChip } from "./MateTemplateChip";
import { MateWatches } from "./MateWatches";
import { MascotPicker } from "./MascotPicker";
import { NewMateDialog } from "./NewMateDialog";
import { useMateDefaultEngine } from "./useMateDefaultEngine";
import { useMateProjects } from "./useMateProjects";
import "./mates.css";

type SaveError =
  | { readonly kind: "conflict" }
  | { readonly kind: "message"; readonly text: string };

/** Mount once (the Mates page, Settings → Mates); open it with `useMateEditor`. Inside a
 * workspace frame, where the app root's MatesDesktopBridge is not mounted, it also shows
 * SynMate's confirmation. */
export function MateSheetHost() {
  return (
    <>
      <MateSheetSwitch />
      {readWorkspaceFrame() ? <MatesConfirmDialog /> : null}
    </>
  );
}

function MateSheetSwitch() {
  const open = useMateEditor((store) => store.open);
  const target = useMateEditor((store) => store.target);
  const session = useMateEditor((store) => store.session);
  const close = useMateEditor((store) => store.close);
  const status = useMatesStore((store) => store.status);
  const mates = useMatesStore((store) => store.data.mates);
  const mate =
    target?.mode === "edit" ? (mates.find((entry) => entry.id === target.mateId) ?? null) : null;
  const mateMissing = open && target?.mode === "edit" && status === "ready" && mate === null;

  useMatesLiveSync();
  // The mate was removed elsewhere while its sheet was open.
  useEffect(() => {
    if (mateMissing && !useMateEditor.getState().busy) close();
  }, [mateMissing, close]);

  if (!open || !target || (target.mode === "edit" && !mate)) return null;
  // A new mate is made in steps; the coding team and every edit use the whole sheet.
  if (
    target.mode === "create" &&
    target.template?.toLowerCase() !== MATE_EDITOR_CREW_TEMPLATE.toLowerCase()
  ) {
    return <NewMateDialog key={session} target={target} mates={mates} onClose={close} />;
  }
  return <MateSheet key={session} target={target} mate={mate} mates={mates} onClose={close} />;
}

function MateSheet({
  target,
  mate,
  mates,
  onClose,
}: {
  readonly target: MateEditorTarget;
  readonly mate: Mate | null;
  readonly mates: readonly Mate[];
  readonly onClose: () => void;
}) {
  const { t, formatLocale } = useTranslation();
  const openMate = useOpenMate();
  const defaultEngine = useMateDefaultEngine();
  const projects = useMateProjects();
  const creating = target.mode === "create";
  const main = mate?.kind === "main";
  const blankMascotIndex = mates.filter((entry) => entry.kind !== "main").length;
  const crewMode =
    creating && target.template?.toLowerCase() === MATE_EDITOR_CREW_TEMPLATE.toLowerCase();

  const [opened] = useState<MateEditorForm>(() => {
    if (mate) return mateEditorFormFromMate(mate);
    const blank = blankMateEditorForm({
      modelSelection: defaultEngine,
      mascotIndex: blankMascotIndex,
    });
    const template = findMateTemplate(target.mode === "create" ? target.template : null);
    return template ? applyMateTemplate(blank, template) : blank;
  });
  const [form, setForm] = useState(opened);
  const [openedWith, setOpenedWith] = useState(opened);
  const [baseMate, setBaseMate] = useState(mate);
  const [paths, setPaths] = useState(opened.paths.join(", "));
  /** A new mate follows the default engine until one is picked. */
  const [enginePicked, setEnginePicked] = useState(!creating);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  // The last failed create: a retry of the same payload reuses its request id.
  const failedAttemptRef = useRef<{ requestId: string; fingerprint: string } | null>(null);
  // A removal is running in SynMate's confirmation.
  const removing = useMatesConfirm((store) => store.busy);
  const busy = saving || removing;
  useEffect(() => {
    useMateEditor.getState().setBusy(busy);
    return () => useMateEditor.getState().setBusy(false);
  }, [busy]);

  const effective: MateEditorForm = {
    ...(enginePicked ? form : { ...form, modelSelection: defaultEngine }),
    paths: paths.split(","),
  };
  const update = (patch: Partial<MateEditorForm>) => {
    setError(null);
    setForm((current) => ({ ...current, ...patch }));
  };
  const crew = missingCrewTemplates(mates);
  const updateInput = !creating && baseMate ? mateUpdateInput(baseMate, effective) : null;
  const issue = crewMode ? null : mateEditorIssue(effective);
  const canSave = crewMode ? crew.length > 0 : issue === null && (creating || updateInput !== null);

  const catalogQuery = useQuery(skillsCatalogQueryOptions());
  const skillGroups = useMemo(
    () => buildSettingsSkillGroups(catalogQuery.data?.skills ?? []),
    [catalogQuery.data?.skills],
  );

  const save = async (forCrew = crewMode) => {
    if (busy || (!forCrew && !canSave) || (forCrew && crew.length === 0)) return;
    const api = readNativeApi();
    if (!api) {
      setError({ kind: "message", text: t("matesEditor:unavailable") });
      return;
    }
    const fingerprint = forCrew
      ? JSON.stringify({ crew: true, modelSelection: effective.modelSelection })
      : JSON.stringify(effective);
    const requestId = resolveSaveAttemptRequestId({
      failed: failedAttemptRef.current,
      fingerprint,
    });
    setSaving(true);
    setError(null);
    try {
      const store = useMatesStore.getState();
      if (forCrew) {
        for (const input of crewCreateInputs({
          mates,
          modelSelection: effective.modelSelection,
          requestId,
        })) {
          store.applyEvent({ type: "mate-upserted", mate: await api.mates.create(input) });
        }
      } else if (creating) {
        const created = await api.mates.create(mateCreateInput(effective, requestId));
        store.applyEvent({ type: "mate-upserted", mate: created });
        openMate(created);
      } else if (updateInput) {
        store.applyEvent({ type: "mate-upserted", mate: await api.mates.update(updateInput) });
      }
      failedAttemptRef.current = null;
      setSaving(false);
      onClose();
    } catch (cause) {
      failedAttemptRef.current = { requestId, fingerprint };
      const text = describeMatesError(cause);
      setError(isMateConflictError(text) ? { kind: "conflict" } : { kind: "message", text });
      setSaving(false);
    }
  };

  // "Reload and retry": the user's edits onto the mate as it is now.
  const reload = () => {
    if (!mate) return;
    const latest = mateEditorFormFromMate(mate);
    const merged = rebaseMateEditorForm({ ...form, paths: paths.split(",") }, openedWith, latest);
    setForm(merged);
    setPaths(
      merged.paths
        .map((path) => path.trim())
        .filter(Boolean)
        .join(", "),
    );
    setOpenedWith(latest);
    setBaseMate(mate);
    setError(null);
  };

  // Once removed, the mate leaves the store and the host closes its sheet (mateMissing).
  const remove = () => {
    if (baseMate && !busy) askToRemoveMate(baseMate);
  };

  const engineField = (
    <EngineField
      label={t("matesEditor:engine")}
      selection={effective.modelSelection}
      onChange={(modelSelection) => {
        setEnginePicked(true);
        update({ modelSelection });
      }}
    />
  );
  const pinnedPaths = new Set(effective.pinnedSkills.map((skill) => skill.path));
  const skillItems: MenuEntry[] =
    skillGroups.length === 0
      ? [
          {
            id: "none",
            label: catalogQuery.isLoading
              ? t("matesEditor:skillsLoading")
              : catalogQuery.isError
                ? t("matesEditor:skillsFailed")
                : t("matesEditor:noSkills"),
            disabled: true,
            onSelect: () => undefined,
          },
        ]
      : skillGroups.map((group) => {
          const path = group.primarySkill.path;
          const checked = pinnedPaths.has(path);
          return {
            id: path,
            label: group.displayName,
            checked,
            keepOpen: true,
            disabled: !checked && effective.pinnedSkills.length >= MATE_PINNED_SKILLS_MAX,
            onSelect: () =>
              update({
                pinnedSkills: checked
                  ? effective.pinnedSkills.filter((skill) => skill.path !== path)
                  : [...effective.pinnedSkills, { name: group.primarySkill.name, path }],
              }),
          };
        });
  const templates = availableMateTemplates(mates);

  const title = crewMode
    ? t("matesEditor:crewTitle")
    : creating
      ? t("matesEditor:newTitle")
      : (baseMate?.name ?? t("matesEditor:editTitle"));

  const footer = (
    <div className="mate-sheet__footer">
      {!creating && !main ? (
        <CapsuleButton kind="danger" compact disabled={busy} onClick={remove}>
          {t("matesEditor:remove")}
        </CapsuleButton>
      ) : null}
      {error ? (
        <span className="mate-sheet__error" role="alert">
          {error.kind === "conflict" ? t("matesEditor:conflict") : error.text}
          {error.kind === "conflict" && mate ? (
            <CapsuleButton kind="normal" small onClick={reload}>
              {t("matesEditor:reload")}
            </CapsuleButton>
          ) : null}
        </span>
      ) : null}
      <span className="mate-sheet__spacer" />
      <CapsuleButton kind="ghost" compact disabled={busy} onClick={onClose}>
        {t("common:form_cancel")}
      </CapsuleButton>
      <CapsuleButton
        kind="primary"
        compact
        loading={saving}
        disabled={busy || !canSave}
        onClick={() => void save()}
      >
        {crewMode
          ? t("matesEditor:createCrew", { count: crew.length })
          : creating
            ? t("matesEditor:create")
            : t("matesEditor:save")}
      </CapsuleButton>
    </div>
  );

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      closable={!busy}
      title={title}
      wide
      footer={footer}
    >
      <div className="mate-sheet">
        {creating ? (
          <div
            className="mate-sheet__templates"
            role="group"
            aria-label={t("matesEditor:startFrom")}
          >
            <span className="mr-0.5 text-ui-sm text-muted-foreground">
              {t("matesEditor:startFrom")}
            </span>
            {templates.map((template) => (
              <MateTemplateChip
                key={template.name}
                template={template}
                chosen={!crewMode && form.name === template.name}
                size="small"
                onPick={() => {
                  if (crewMode) useMateEditor.getState().openCreate({ template: template.name });
                  else update(applyMateTemplate(form, template));
                }}
              />
            ))}
            {crew.length > 1 && !crewMode ? (
              <CapsuleButton
                kind="ghost"
                small
                title={t("matesEditor:crewDescription", {
                  names: new Intl.ListFormat(formatLocale).format(crew.map((entry) => entry.name)),
                })}
                disabled={busy}
                onClick={() => void save(true)}
              >
                {t("matesEditor:crewButton", { count: crew.length })}
              </CapsuleButton>
            ) : null}
          </div>
        ) : null}
        {crewMode ? (
          <>
            <p className="m-0 text-ui-sm text-muted-foreground">
              {crew.length === 0
                ? t("matesEditor:crewComplete")
                : t("matesEditor:crewDescription", {
                    names: new Intl.ListFormat(formatLocale).format(
                      crew.map((entry) => entry.name),
                    ),
                  })}
            </p>
            <ul className="mate-sheet__crew">
              {crew.map((template) => (
                <li key={template.name} className="mate-sheet__crew-row">
                  <MateMascot
                    shape={template.mascot.shape}
                    color={template.mascot.color}
                    size={28}
                  />
                  <span className="mate-sheet__crew-text">
                    <span className="mate-sheet__crew-name">{template.name}</span>
                    <span className="m-0 text-ui-sm text-muted-foreground">{template.role}</span>
                  </span>
                </li>
              ))}
            </ul>
            <MateFieldRows>{engineField}</MateFieldRows>
            <p className="m-0 text-ui-sm text-muted-foreground">{t("matesEditor:modelHint")}</p>
          </>
        ) : (
          <>
            <div className="mate-sheet__look">
              {main && mate ? (
                <MateFace mate={mate} size={56} mood="idle" />
              ) : (
                <MateMascot
                  shape={effective.mascot.shape}
                  color={effective.mascot.color}
                  size={56}
                />
              )}
              {main ? (
                <p className="m-0 text-ui-sm text-muted-foreground">
                  {t("matesEditor:mainDescription")}
                </p>
              ) : (
                <MascotPicker mascot={effective.mascot} onChange={(mascot) => update({ mascot })} />
              )}
            </div>
            <div className="mate-sheet__pair">
              <Field title={t("matesEditor:name")}>
                <TextField
                  value={effective.name}
                  onChange={(name) => update({ name })}
                  placeholder={t("matesEditor:namePlaceholder")}
                  disabled={main}
                  maxLength={MATE_NAME_MAX_LENGTH}
                  aria-label={t("matesEditor:name")}
                />
              </Field>
              <Field title={t("matesEditor:role")}>
                <TextField
                  value={effective.role}
                  onChange={(role) => update({ role })}
                  placeholder={t("matesEditor:rolePlaceholder")}
                  disabled={main}
                  maxLength={MATE_ROLE_MAX_LENGTH}
                  aria-label={t("matesEditor:role")}
                />
              </Field>
            </div>
            <MateFieldRows>
              {main ? null : (
                <ProjectsField form={effective} projects={projects} onChange={update} />
              )}
              {engineField}
              <EngineField
                label={t("matesEditor:taskEngine")}
                selection={effective.taskModelSelection ?? effective.modelSelection}
                onChange={(taskModelSelection) => update({ taskModelSelection })}
                sameAs={{
                  checked: effective.taskModelSelection === null,
                  label: t("matesEditor:sameTaskEngine"),
                  onSelect: () => update({ taskModelSelection: null }),
                }}
              />
              <AutonomyField
                value={effective.autonomy}
                onChange={(autonomy) => update({ autonomy })}
              />
            </MateFieldRows>
            <p className="m-0 text-ui-sm text-muted-foreground">
              {main ? t("matesEditor:mainScope") : t("matesEditor:startHint")}
            </p>
            {!main ? (
              <FoldersField
                value={paths}
                onChange={(next) => {
                  setError(null);
                  setPaths(next);
                }}
              />
            ) : null}
            <Field title={t("matesEditor:instructions")} hint={t("matesEditor:instructionsHelper")}>
              <Textarea
                value={effective.instructions}
                maxLength={MATE_INSTRUCTIONS_MAX_LENGTH}
                rows={5}
                placeholder={t("matesEditor:instructionsPlaceholder")}
                aria-label={t("matesEditor:instructions")}
                onChange={(event) => update({ instructions: event.target.value })}
              />
            </Field>
            <div className="mate-sheet__pair">
              <Field title={t("matesEditor:skills")} hint={t("matesEditor:skillsDescription")}>
                <Menu
                  label={t("matesEditor:chooseSkills")}
                  items={skillItems}
                  place="below-start"
                  trigger={
                    <CapsuleButton kind="normal" compact className="mate-sheet__engine">
                      <span className="min-w-0 truncate">
                        {effective.pinnedSkills.length > 0
                          ? effective.pinnedSkills.map((skill) => skill.name).join(", ")
                          : t("matesEditor:chooseSkills")}
                      </span>
                    </CapsuleButton>
                  }
                />
              </Field>
              {!main ? (
                <Field title={t("matesEditor:pinned")} hint={t("matesEditor:pinnedDescription")}>
                  <Switch
                    checked={effective.pinned}
                    aria-label={t("matesEditor:pinned")}
                    onCheckedChange={(pinned) => update({ pinned })}
                  />
                </Field>
              ) : null}
            </div>
            {mate ? <MateWatches threadId={mate.threadId} /> : null}
            {mate ? <MateRules mate={mate} /> : null}
            {issue === "projects-required" ? (
              <p className="mate-sheet__error">{t("matesEditor:projectsRequired")}</p>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
