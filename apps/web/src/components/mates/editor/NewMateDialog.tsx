// FILE: NewMateDialog.tsx
// Purpose: New mate, made from scratch on one screen: who it is (name, role, look), its
//          instructions, and where it starts (projects, engine, new work: the same rows as the
//          mate sheet's, MateFields.tsx). Nothing is picked for the user: the form opens blank,
//          and a preset is an optional menu that fills only the fields the user has not changed
//          (newMate.logic.ts). With more than one computer a Computer step comes first (a mate
//          lives where it is created, so another computer opens its own Mates page at the mate
//          step). Create sends `mates.create` (one request id per submit, reused when the same
//          submit is retried).
// Layer: SynMate editor UI
// Exports: NewMateDialog, ComputerStep

import {
  MATE_INSTRUCTIONS_MAX_LENGTH,
  MATE_NAME_MAX_LENGTH,
  MATE_ROLE_MAX_LENGTH,
  type Mate,
} from "@synara/contracts";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { resolveSaveAttemptRequestId } from "~/components/chat/group/groupSettingsDialog.logic";
import { useWorkspaceComputers } from "~/components/hosts/ComputerPicker";
import { useOpenMate } from "~/components/mates/matesNav";
import { Textarea } from "~/components/ui/textarea";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { useTranslation } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { CheckIcon, ChevronDownIcon, MonitorIcon } from "~/lib/icons";
import { readNativeApi } from "~/nativeApi";
import { useMatesStore } from "~/mates/matesStore";

import { describeMatesError } from "../matesErrors";
import { Dialog } from "../kit/Dialog";
import { CapsuleButton, Dot, Field } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";
import { Menu, type MenuEntry } from "../kit/Menu";
import {
  MATE_EDITOR_CREW_TEMPLATE,
  availableMateTemplates,
  blankMateEditorForm,
  mateCreateInput,
  findMateTemplate,
  missingCrewTemplates,
  type MateEditorForm,
} from "./mateEditor.logic";
import { useMateEditor, type MateEditorTarget } from "./mateEditorStore";
import { AutonomyField, MateFieldRows, EngineField, ProjectsField } from "./MateFields";
import { MascotPicker } from "./MascotPicker";
import {
  fillMateIdentity,
  mateIdentity,
  newMateStepIssue,
  newMateSteps,
  type MateIdentity,
  type NewMateStep,
} from "./newMate.logic";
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
  const [initial] = useState(() => {
    const blank = blankMateEditorForm({
      modelSelection: defaultEngine,
      mascotIndex: mates.filter((entry) => entry.kind !== "main").length,
    });
    // Opened on a preset (a template name): the same fill as picking it from the menu.
    const template = findMateTemplate(target.template);
    return { blank: mateIdentity(blank), ...fillMateIdentity(blank, blank, template ?? blank) };
  });
  /** The blank mate: what "Blank" goes back to for the fields the user has not changed. */
  const blank = initial.blank;
  const [form, setForm] = useState<MateEditorForm>(initial.form);
  /** What the blank form or the last preset put in each field (see fillMateIdentity). */
  const [filled, setFilled] = useState<MateIdentity>(initial.filled);
  /** The preset picked last, checked in the menu; null: blank. */
  const [preset, setPreset] = useState<string | null>(
    () => findMateTemplate(target.template)?.name ?? null,
  );
  /** A new mate follows the default engine until one is picked. */
  const [enginePicked, setEnginePicked] = useState(false);
  /** Create was pressed while something was missing: say what, next to it. */
  const [attempted, setAttempted] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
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
  const pickPreset = (next: MateIdentity, name: string | null) => {
    const result = fillMateIdentity(form, filled, next);
    setError(null);
    setForm(result.form);
    setFilled(result.filled);
    setPreset(name);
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
    if (saving) return;
    if (issue) {
      // Say what is missing and go to it; a missing name is the one field to type.
      setAttempted(true);
      if (issue === "name-required") nameRef.current?.focus();
      return;
    }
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
      : { title: t("matesEditor:mateQuestion"), hint: t("matesEditor:mateHint") };
  const name = effective.name.trim();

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
      <CapsuleButton kind="primary" loading={saving} onClick={next}>
        {!last
          ? t("matesEditor:continue")
          : name
            ? t("matesEditor:createNamed", { value0: name })
            : t("matesEditor:create")}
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
          {steps.length > 1 ? (
            <span className="new-mate__step">
              {t("matesEditor:stepOf", { current: index + 1, total: steps.length })}
            </span>
          ) : null}
        </span>
      }
      footer={footer}
    >
      <div className="new-mate">
        {steps.length > 1 ? (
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
        ) : null}
        <div className="new-mate__head">
          <div className="new-mate__question">
            <h2 className="new-mate__title">{question.title}</h2>
            <p className="new-mate__hint">{question.hint}</p>
          </div>
          {step === "mate" ? (
            <PresetMenu
              mates={mates}
              preset={preset}
              onPick={(template) => pickPreset(template, template.name)}
              onBlank={() => pickPreset(blank, null)}
            />
          ) : null}
        </div>
        {step === "computer" ? (
          <ComputerStep
            computers={computers}
            localId={localId}
            value={computerId}
            onChange={setComputerId}
          />
        ) : (
          <MateStep
            form={effective}
            projects={projects}
            nameRef={nameRef}
            nameMissing={attempted && issue === "name-required"}
            projectsMissing={issue === "projects-required"}
            onChange={update}
            onEngine={(modelSelection) => {
              setEnginePicked(true);
              update({ modelSelection });
            }}
            onEnter={next}
          />
        )}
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

/**
 * "Use a preset": the roles a mate can start from, as a menu beside the question, so a blank
 * mate stays the way in. A pick fills only what the user has not changed; "Blank" empties what
 * a preset filled. The coding team opens its own sheet.
 */
function PresetMenu({
  mates,
  preset,
  onPick,
  onBlank,
}: {
  readonly mates: readonly Mate[];
  readonly preset: string | null;
  readonly onPick: (template: ReturnType<typeof availableMateTemplates>[number]) => void;
  readonly onBlank: () => void;
}) {
  const { t, formatLocale } = useTranslation();
  const templates = availableMateTemplates(mates);
  const crew = missingCrewTemplates(mates);
  if (templates.length === 0) return null;
  const items: MenuEntry[] = [
    { section: t("matesEditor:presetSection") },
    {
      id: "blank",
      label: t("matesEditor:blank"),
      detail: t("matesEditor:blankDetail"),
      checked: preset === null,
      onSelect: onBlank,
    },
    ...templates.map(
      (template): MenuEntry => ({
        id: template.name,
        label: template.name,
        detail: template.role,
        glyph: (
          <MateMascot shape={template.mascot.shape} color={template.mascot.color} size={14} still />
        ),
        checked: preset === template.name,
        onSelect: () => onPick(template),
      }),
    ),
    ...(crew.length > 1
      ? ([
          { rule: true },
          {
            id: "crew",
            label: t("matesEditor:crewChip", { count: crew.length }),
            detail: new Intl.ListFormat(formatLocale).format(crew.map((entry) => entry.name)),
            onSelect: () =>
              useMateEditor.getState().openCreate({ template: MATE_EDITOR_CREW_TEMPLATE }),
          },
        ] satisfies MenuEntry[])
      : []),
  ];
  return (
    <Menu
      label={t("matesEditor:usePreset")}
      place="below-end"
      items={items}
      trigger={
        <CapsuleButton kind="ghost" compact className="new-mate__preset">
          {t("matesEditor:usePreset")}
          <ChevronDownIcon className="size-3.5" />
        </CapsuleButton>
      }
    />
  );
}

function MateStep({
  form,
  projects,
  nameRef,
  nameMissing,
  projectsMissing,
  onChange,
  onEngine,
  onEnter,
}: {
  readonly form: MateEditorForm;
  readonly projects: ReturnType<typeof useMateProjects>;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  /** Create was pressed without a name. */
  readonly nameMissing: boolean;
  readonly projectsMissing: boolean;
  readonly onChange: (patch: Partial<MateEditorForm>) => void;
  readonly onEngine: (selection: MateEditorForm["modelSelection"]) => void;
  readonly onEnter: () => void;
}) {
  const { t } = useTranslation();
  const nameErrorId = useId();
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
            ref={nameRef}
            className="new-mate__name"
            value={form.name}
            placeholder={t("matesEditor:newNamePlaceholder")}
            maxLength={MATE_NAME_MAX_LENGTH}
            aria-label={t("matesEditor:name")}
            aria-required
            aria-invalid={nameMissing || undefined}
            aria-describedby={nameMissing ? nameErrorId : undefined}
            autoFocus
            onChange={(event) => onChange({ name: event.target.value })}
            onKeyDown={onKeyDown}
          />
          <input
            className="new-mate__role"
            value={form.role}
            placeholder={t("matesEditor:newRolePlaceholder")}
            maxLength={MATE_ROLE_MAX_LENGTH}
            aria-label={t("matesEditor:role")}
            onChange={(event) => onChange({ role: event.target.value })}
            onKeyDown={onKeyDown}
          />
          {nameMissing ? (
            <p id={nameErrorId} className="mate-sheet__error" role="alert">
              {t("matesEditor:nameRequired")}
            </p>
          ) : null}
        </div>
      </div>
      <MascotPicker mascot={form.mascot} onChange={(mascot) => onChange({ mascot })} />
      <Field title={t("matesEditor:instructions")} hint={t("matesEditor:instructionsNewHint")}>
        <Textarea
          value={form.instructions}
          maxLength={MATE_INSTRUCTIONS_MAX_LENGTH}
          rows={3}
          placeholder={t("matesEditor:instructionsPlaceholder")}
          aria-label={t("matesEditor:instructions")}
          onChange={(event) => onChange({ instructions: event.target.value })}
        />
      </Field>
      <MateFieldRows>
        <ProjectsField form={form} projects={projects} onChange={onChange} />
        <EngineField
          label={t("matesEditor:engineSection")}
          selection={form.modelSelection}
          onChange={onEngine}
        />
        <AutonomyField value={form.autonomy} onChange={(autonomy) => onChange({ autonomy })} />
      </MateFieldRows>
      {projectsMissing ? (
        <p className="mate-sheet__error" role="alert">
          {t("matesEditor:projectsRequired")}
        </p>
      ) : (
        <p className="m-0 text-ui-sm text-muted-foreground">{t("matesEditor:startHint")}</p>
      )}
    </>
  );
}
