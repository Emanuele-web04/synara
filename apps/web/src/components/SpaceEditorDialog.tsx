import { SPACE_NAME_MAX_LENGTH } from "@synara/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { handleRadioGridKeyDown } from "~/lib/radioGridKeyboard";
import { DEFAULT_SPACE_ICON, DEFAULT_VOID_SPACE_ICON } from "~/lib/spaceGrouping";
import { suggestSpaceIcon } from "~/lib/spaceIconSuggestion";

import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  dialogFieldLabelClassName,
} from "./ui/dialog";
import { Input } from "./ui/input";
import {
  SPACE_ICON_OPTIONS,
  SPACE_ICON_LABEL_KEYS,
  SpaceIcon,
  VOID_SPACE_ICON_OPTIONS,
  type SpaceIconValue,
} from "./SpaceIcon";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";

const FIELD_LABEL_CLASS_NAME = dialogFieldLabelClassName;

const ICON_CELL_CLASS_NAME =
  "flex aspect-square cursor-pointer items-center justify-center rounded-lg border text-muted-foreground transition-colors outline-hidden hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";

export interface SpaceEditorValue {
  readonly name: string;
  readonly icon: SpaceIconValue;
}

export type SpaceEditorMode = "create" | "edit" | "void";

/** Seed only on closed to open: initialValue is live, so another window's rename must not overwrite what is being typed. */
function useSpaceEditorFields(
  open: boolean,
  mode: SpaceEditorMode,
  initialValue: SpaceEditorValue | undefined,
  defaultIcon: SpaceIconValue,
) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<SpaceIconValue>(defaultIcon);
  /** In create mode the icon tracks the name until the user taps the grid; editing starts pinned so a rename never swaps a chosen icon. */
  const [iconPinned, setIconPinned] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [seededOpen, setSeededOpen] = useState(false);
  if (open !== seededOpen) {
    setSeededOpen(open);
    if (open) {
      setName(initialValue?.name ?? "");
      setIcon(initialValue?.icon ?? defaultIcon);
      setIconPinned(mode !== "create");
      setSubmitting(false);
      setSubmitError(null);
    }
  }
  return {
    name,
    setName,
    icon,
    setIcon,
    iconPinned,
    setIconPinned,
    submitting,
    setSubmitting,
    submitError,
    setSubmitError,
  };
}

export function SpaceEditorDialog(props: {
  open: boolean;
  mode: SpaceEditorMode;
  initialValue?: SpaceEditorValue | undefined;
  existingNames: ReadonlyArray<string>;
  onOpenChange: (open: boolean) => void;
  onSubmit: (value: SpaceEditorValue) => Promise<void> | void;
}) {
  const { t } = useTranslation();

  const isVoid = props.mode === "void";
  const iconOptions = isVoid ? VOID_SPACE_ICON_OPTIONS : SPACE_ICON_OPTIONS;
  const defaultIcon: SpaceIconValue = isVoid ? DEFAULT_VOID_SPACE_ICON : DEFAULT_SPACE_ICON;
  const {
    name,
    setName,
    icon,
    setIcon,
    iconPinned,
    setIconPinned,
    submitting,
    setSubmitting,
    submitError,
    setSubmitError,
  } = useSpaceEditorFields(props.open, props.mode, props.initialValue, defaultIcon);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const fieldId = useId();
  const nameInputId = `${fieldId}-name`;
  const nameErrorId = `${fieldId}-name-error`;
  const iconLegendId = `${fieldId}-icon-legend`;

  useEffect(() => {
    if (!props.open) return;
    // Deferred a frame: the dialog moves focus itself on open, so selecting the name must happen after that lands.
    const frame = requestAnimationFrame(() => nameInputRef.current?.select());
    return () => cancelAnimationFrame(frame);
  }, [props.open]);

  const trimmedName = name.trim();
  const duplicateName = props.existingNames.some(
    (existingName) => existingName.trim().toLowerCase() === trimmedName.toLowerCase(),
  );
  const nameError =
    trimmedName.length === 0
      ? t("workspace:spaceNameRequired")
      : duplicateName
        ? // Deliberately not "a space with this name": the taken name may be Void's, which is not a space.
          t("workspace:spaceNameTaken")
        : null;
  const visibleNameError = name.length > 0 ? nameError : null;

  const submit = async () => {
    if (nameError || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await props.onSubmit({ name: trimmedName, icon });
      props.onOpenChange(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : t("common:unableToSaveTheSpace"));
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {props.mode === "create"
              ? t("workspace:newSpace")
              : isVoid
                ? t("common:editUnfiledGroup")
                : t("common:editSpace")}
          </DialogTitle>
          <DialogDescription>
            {props.mode === "create"
              ? t("common:groupProjectsIntoAFocusedWorkContextProjectsYou")
              : isVoid
                ? t("common:nameTheGroupThatHoldsProjectsYouHavenT")
                : t("common:renameThisSpaceOrGiveItADifferentIcon")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          {/* The error sits outside the label because text inside a wrapping label becomes part of the field's accessible name. */}
          <div className="space-y-1.5">
            <label htmlFor={nameInputId} className={cn("block", FIELD_LABEL_CLASS_NAME)}>
              {t("common:scripts_name")}
            </label>
            <Input
              id={nameInputId}
              ref={nameInputRef}
              value={name}
              maxLength={SPACE_NAME_MAX_LENGTH}
              aria-invalid={Boolean(visibleNameError)}
              {...(visibleNameError ? { "aria-describedby": nameErrorId } : {})}
              onChange={(event) => {
                setName(event.target.value);
                if (!iconPinned) setIcon(suggestSpaceIcon(event.target.value));
              }}
              onKeyDown={(event) => {
                if (isImeComposingKeyEvent(event.nativeEvent)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submit();
                }
              }}
              placeholder={isVoid ? t("common:unfiled") : t("common:work")}
            />
            {visibleNameError ? (
              <p id={nameErrorId} role="alert" className="text-ui-xs text-destructive">
                {visibleNameError}
              </p>
            ) : null}
          </div>

          <fieldset>
            <legend id={iconLegendId} className={cn("mb-2", FIELD_LABEL_CLASS_NAME)}>
              {t("workspace:icon")}
            </legend>
            <div
              role="radiogroup"
              aria-labelledby={iconLegendId}
              // The grid reflows between 10 and 5 columns, so the icons are driven as one linear radio group.
              onKeyDown={(event) => handleRadioGridKeyDown(event, "[data-space-icon]")}
              className="grid grid-cols-10 gap-1.5 max-sm:grid-cols-5"
            >
              {iconOptions.map((option) => {
                const selected = icon === option.name;
                return (
                  <button
                    key={option.name}
                    type="button"
                    role="radio"
                    data-space-icon
                    aria-checked={selected}
                    aria-label={t(SPACE_ICON_LABEL_KEYS[option.name])}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => {
                      setIcon(option.name);
                      setIconPinned(true);
                    }}
                    className={cn(
                      ICON_CELL_CLASS_NAME,
                      selected
                        ? "border-[color:var(--color-border-heavy)] bg-foreground/9 text-foreground"
                        : "border-transparent bg-foreground/3",
                    )}
                  >
                    <SpaceIcon icon={option.name} />
                  </button>
                );
              })}
            </div>
          </fieldset>
          {submitError ? (
            <p role="alert" className="text-ui-xs text-destructive">
              {submitError}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)} disabled={submitting}>
            {t("common:form_cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={Boolean(nameError) || submitting}>
            {submitting
              ? t("common:saving")
              : props.mode === "create"
                ? t("common:createSpace")
                : t("computer:form_save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
