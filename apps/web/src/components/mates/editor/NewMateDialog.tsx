// FILE: NewMateDialog.tsx
// Purpose: New mate in steps (Paper "11 New mate", variant A), one question per screen under a thin
//          progress line: which computer (only with more than one; a mate lives where it is
//          created, so another computer opens its own Mates page at the Mate step), who it is
//          (look, name, role, or a template), and where it starts (projects, engine, new work:
//          the same rows as the mate sheet's, MateFields.tsx; then instructions). Those are only
//          defaults: in its chat the user can ask it to work in another project or on another
//          engine. Create on the last step sends `mates.create` (one request id per submit,
//          reused when the same submit is retried).
// Layer: SynMate editor UI
// Exports: NewMateDialog, ComputerStep

import {
  MATE_INSTRUCTIONS_MAX_LENGTH,
  MATE_NAME_MAX_LENGTH,
  MATE_ROLE_MAX_LENGTH,
  type Mate,
} from "@synara/contracts";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { resolveSaveAttemptRequestId } from "~/components/chat/group/groupSettingsDialog.logic";
import { useWorkspaceComputers } from "~/components/hosts/ComputerPicker";
import { useOpenMate } from "~/components/mates/matesNav";
import { Textarea } from "~/components/ui/textarea";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { useTranslation } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { CheckIcon, MonitorIcon, PlusIcon } from "~/lib/icons";
import { readNativeApi } from "~/nativeApi";
import { useMatesStore } from "~/mates/matesStore";

import { describeMatesError } from "../matesErrors";
import { Dialog } from "../kit/Dialog";
import { CapsuleButton, Dot } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";
import {
  MATE_EDITOR_CREW_TEMPLATE,
  applyMateTemplate,
  availableMateTemplates,
  blankMateEditorForm,
  mateCreateInput,
  findMateTemplate,
  missingCrewTemplates,
  type MateEditorForm,
} from "./mateEditor.logic";
import { useMateEditor, type MateEditorTarget } from "./mateEditorStore";
import { AutonomyField, MateFieldRows, EngineField, ProjectsField } from "./MateFields";
import { MateTemplateChip } from "./MateTemplateChip";
import { MascotPicker } from "./MascotPicker";
import { newMateStepIssue, newMateSteps, type NewMateStep } from "./newMate.logic";
import { useMateDefaultEngine } from "./useMateDefaultEngine";
import { useMateProjects } from "./useMateProjects";
import "./mates.css";
import "./newMate.css";

/** The Mates page with New mate open at the Mate step (`?new=mate`). */
const NEW_MATE_PATH = "/mates?new=mate";

type CreateTarget = Extract<MateEditorTarget, { readonly mode: "create" }>;

export function NewMateDialog({
  target,
  mates,
  onClose,
}: {
  readonly target: CreateTarget;
  readonly mates: readonly Mate[];
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const openMate = useOpenMate();
  const defaultEngine = useMateDefaultEngine();
  const projects = useMateProjects();
  const { computers, localId, currentId, openOn } = useWorkspaceComputers();
  const steps = newMateSteps(
    readExecutionContext()?.controller.capabilities.remoteConnections === true &&
      computers.length > 1,
  );

  const [chosenStep, setStep] = useState<NewMateStep>(() => target.startAt ?? "computer");
  // A computer that goes away (or the only one) leaves the steps without the Computer step.
  const step = steps.includes(chosenStep) ? chosenStep : "mate";
  const index = steps.indexOf(step);
  const [computerId, setComputerId] = useState(currentId);
  const [form, setForm] = useState<MateEditorForm>(() => {
    const blank = blankMateEditorForm({
      modelSelection: defaultEngine,
      mascotIndex: mates.filter((entry) => entry.kind !== "main").length,
    });
    const template = findMateTemplate(target.template);
    return template ? applyMateTemplate(blank, template) : blank;
  });
  /** A new mate follows the default engine until one is picked. */
  const [enginePicked, setEnginePicked] = useState(false);
  /** "open": shown since the step opened (a template's); "added": the user just asked for it. */
  const [instructions, setInstructions] = useState<"closed" | "open" | "added">(
    form.instructions.length > 0 ? "open" : "closed",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last failed create: a retry of the same payload reuses its request id.
  const failedAttemptRef = useRef<{ requestId: string; fingerprint: string } | null>(null);
  useEffect(() => {
    useMateEditor.getState().setBusy(saving);
    return () => useMateEditor.getState().setBusy(false);
  }, [saving]);

  const effective: MateEditorForm = enginePicked
    ? form
    : { ...form, modelSelection: defaultEngine };
  const issue = newMateStepIssue(step, effective);
  const last = index === steps.length - 1;
  const update = (patch: Partial<MateEditorForm>) => {
    setError(null);
    setForm((current) => ({ ...current, ...patch }));
  };

  const create = async () => {
    if (saving || issue) return;
    const api = readNativeApi();
    if (!api) {
      setError(t("matesEditor:unavailable"));
      return;
    }
    const fingerprint = JSON.stringify(effective);
    const requestId = resolveSaveAttemptRequestId({
      failed: failedAttemptRef.current,
      fingerprint,
    });
    setSaving(true);
    setError(null);
    try {
      const created = await api.mates.create(mateCreateInput(effective, requestId));
      useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: created });
      failedAttemptRef.current = null;
      setSaving(false);
      onClose();
      openMate(created);
    } catch (cause) {
      failedAttemptRef.current = { requestId, fingerprint };
      setError(describeMatesError(cause));
      setSaving(false);
    }
  };

  const next = () => {
    if (saving || issue) return;
    // Another computer makes the mate on its own page.
    if (step === "computer" && computerId !== currentId) {
      if (openOn(computerId, NEW_MATE_PATH)) onClose();
      return;
    }
    const following = steps[index + 1];
    if (following) setStep(following);
    else void create();
  };
  const back = () => {
    const previous = steps[index - 1];
    if (previous) setStep(previous);
    else onClose();
  };

  const question =
    step === "computer"
      ? { title: t("matesEditor:computerQuestion"), hint: t("matesEditor:computerHint") }
      : step === "mate"
        ? { title: t("matesEditor:mateQuestion"), hint: t("matesEditor:mateHint") }
        : { title: t("matesEditor:startQuestion"), hint: t("matesEditor:startHint") };

  const footer = (
    <div className="mate-sheet__footer new-mate__footer">
      {error ? (
        <span className="mate-sheet__error" role="alert">
          {error}
        </span>
      ) : null}
      <span className="mate-sheet__spacer" />
      <CapsuleButton kind="ghost" disabled={saving} onClick={back}>
        {index === 0 ? t("common:form_cancel") : t("common:app_back")}
      </CapsuleButton>
      <CapsuleButton kind="primary" loading={saving} disabled={issue !== null} onClick={next}>
        {last
          ? t("matesEditor:createNamed", { value0: effective.name.trim() })
          : t("matesEditor:continue")}
      </CapsuleButton>
    </div>
  );

  return (
    <Dialog
      open
      onClose={() => !saving && onClose()}
      closable={!saving}
      title={
        <span className="new-mate__eyebrow">
          {t("matesEditor:newTitle")}
          <span className="new-mate__step">
            {t("matesEditor:stepOf", { current: index + 1, total: steps.length })}
          </span>
        </span>
      }
      footer={footer}
    >
      <div className="new-mate">
        <div
          className="new-mate__progress"
          role="progressbar"
          aria-label={t("matesEditor:stepOf", { current: index + 1, total: steps.length })}
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={index + 1}
        >
          <span style={{ width: `${((index + 1) / steps.length) * 100}%` }} />
        </div>
        <div className="new-mate__question">
          <h2 className="new-mate__title">{question.title}</h2>
          <p className="new-mate__hint">{question.hint}</p>
        </div>
        {step === "computer" ? (
          <ComputerStep
            computers={computers}
            localId={localId}
            value={computerId}
            onChange={setComputerId}
          />
        ) : step === "mate" ? (
          <MateStep form={effective} mates={mates} onChange={update} onEnter={next} />
        ) : (
          <StartStep
            form={effective}
            projects={projects}
            instructions={instructions}
            onAddInstructions={() => setInstructions("added")}
            onChange={update}
            onEngine={(modelSelection) => {
              setEnginePicked(true);
              update({ modelSelection });
            }}
          />
        )}
        {step === "start" && issue === "projects-required" ? (
          <p className="mate-sheet__error">{t("matesEditor:projectsRequired")}</p>
        ) : null}
      </div>
    </Dialog>
  );
}

export function ComputerStep({
  computers,
  localId,
  value,
  onChange,
}: {
  readonly computers: ReturnType<typeof useWorkspaceComputers>["computers"];
  readonly localId: string;
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  // Arrow keys move the pick among the computers that can take a mate (Synara's radio groups).
  const choosable = computers
    .filter((computer) => computer.available)
    .map((computer) => computer.id);
  const radio = useRadioGroupKeyboardNav<string>({
    values: choosable,
    value,
    onValueChange: onChange,
  });
  return (
    <div className="new-mate__computers" role="radiogroup" aria-label={t("matesEditor:computer")}>
      {computers.map((computer) => {
        // This computer's detail is its name; a connected one's detail is its connection.
        const here = computer.id === localId;
        const chosen = computer.id === value;
        const item = radio(computer.id);
        return (
          <button
            key={computer.id}
            type="button"
            role="radio"
            aria-checked={chosen}
            disabled={!computer.available}
            className="new-mate__computer"
            ref={item.ref}
            // The pick is the tab stop; with none among these, the first that can take a mate.
            tabIndex={
              choosable.includes(value) ? item.tabIndex : computer.id === choosable[0] ? 0 : -1
            }
            onKeyDown={item.onKeyDown}
            onClick={() => onChange(computer.id)}
          >
            <span className="new-mate__computer-icon">
              <MonitorIcon className="size-5" />
            </span>
            <span className="new-mate__computer-text">
              <span className="new-mate__computer-name">
                {here ? computer.detail : computer.label}
              </span>
              <span className="new-mate__computer-meta">
                <Dot tone={computer.available ? "good" : "muted"} small />
                {here ? computer.label : computer.detail}
              </span>
            </span>
            <span className="new-mate__radio" aria-hidden>
              {chosen ? <CheckIcon className="size-3" /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MateStep({
  form,
  mates,
  onChange,
  onEnter,
}: {
  readonly form: MateEditorForm;
  readonly mates: readonly Mate[];
  readonly onChange: (patch: Partial<MateEditorForm>) => void;
  readonly onEnter: () => void;
}) {
  const { t } = useTranslation();
  const templates = availableMateTemplates(mates);
  const crew = missingCrewTemplates(mates);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onEnter();
  };
  return (
    <>
      <div className="new-mate__identity">
        <span className="new-mate__face">
          <MateMascot shape={form.mascot.shape} color={form.mascot.color} size={56} />
        </span>
        <div className="new-mate__fields">
          <input
            className="new-mate__name"
            value={form.name}
            placeholder={t("matesEditor:namePlaceholder")}
            maxLength={MATE_NAME_MAX_LENGTH}
            aria-label={t("matesEditor:name")}
            autoFocus
            onChange={(event) => onChange({ name: event.target.value })}
            onKeyDown={onKeyDown}
          />
          <input
            className="new-mate__role"
            value={form.role}
            placeholder={t("matesEditor:rolePlaceholder")}
            maxLength={MATE_ROLE_MAX_LENGTH}
            aria-label={t("matesEditor:role")}
            onChange={(event) => onChange({ role: event.target.value })}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <MascotPicker mascot={form.mascot} onChange={(mascot) => onChange({ mascot })} large />
      {templates.length > 0 || crew.length > 1 ? (
        <div className="new-mate__templates" role="group" aria-label={t("matesEditor:orStartFrom")}>
          <span className="new-mate__templates-label">{t("matesEditor:orStartFrom")}</span>
          <div className="new-mate__template-row">
            {templates.map((template) => (
              <MateTemplateChip
                key={template.name}
                template={template}
                chosen={form.name === template.name}
                size="compact"
                filled
                onPick={() => onChange(applyMateTemplate(form, template))}
              />
            ))}
            {crew.length > 1 ? (
              <CapsuleButton
                kind="normal"
                compact
                onClick={() =>
                  useMateEditor.getState().openCreate({ template: MATE_EDITOR_CREW_TEMPLATE })
                }
              >
                {/* The team's faces, a little stack of the mates it adds. */}
                <span className="new-mate__crew-faces" aria-hidden>
                  {crew.slice(0, 3).map((template) => (
                    <MateMascot
                      key={template.name}
                      shape={template.mascot.shape}
                      color={template.mascot.color}
                      size={12}
                      still
                    />
                  ))}
                </span>
                {t("matesEditor:crewChip", { count: crew.length })}
              </CapsuleButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

function StartStep({
  form,
  projects,
  instructions,
  onAddInstructions,
  onChange,
  onEngine,
}: {
  readonly form: MateEditorForm;
  readonly projects: ReturnType<typeof useMateProjects>;
  readonly instructions: "closed" | "open" | "added";
  readonly onAddInstructions: () => void;
  readonly onChange: (patch: Partial<MateEditorForm>) => void;
  readonly onEngine: (selection: MateEditorForm["modelSelection"]) => void;
}) {
  const { t } = useTranslation();
  return (
    <MateFieldRows>
      <ProjectsField form={form} projects={projects} onChange={onChange} />
      <EngineField
        label={t("matesEditor:engineSection")}
        selection={form.modelSelection}
        onChange={onEngine}
      />
      <AutonomyField value={form.autonomy} onChange={(autonomy) => onChange({ autonomy })} />
      {instructions !== "closed" ? (
        <div className="new-mate__instructions">
          <Textarea
            autoFocus={instructions === "added"}
            value={form.instructions}
            maxLength={MATE_INSTRUCTIONS_MAX_LENGTH}
            rows={4}
            placeholder={t("matesEditor:instructionsPlaceholder")}
            aria-label={t("matesEditor:instructions")}
            onChange={(event) => onChange({ instructions: event.target.value })}
          />
        </div>
      ) : (
        <button type="button" className="new-mate__add" onClick={onAddInstructions}>
          <PlusIcon className="size-3.5" />
          {t("matesEditor:addInstructions")}
        </button>
      )}
    </MateFieldRows>
  );
}
