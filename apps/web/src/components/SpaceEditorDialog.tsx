// FILE: SpaceEditorDialog.tsx
// Purpose: Shared create/edit dialog for a Space name and curated Central icon.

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

const FIELD_LABEL_CLASS_NAME = dialogFieldLabelClassName;

const ICON_CELL_CLASS_NAME =
  "flex aspect-square cursor-pointer items-center justify-center rounded-lg border text-muted-foreground transition-colors outline-hidden hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";

export interface SpaceEditorValue {
  readonly name: string;
  readonly icon: SpaceIconValue;
}

/**
 * `void` edits the group of projects that are in no Space. It is the same form — a name and
 * an icon — over a presentation preference instead of a stored row, so it shares this dialog
 * rather than growing a near-identical second one.
 */
export type SpaceEditorMode = "create" | "edit" | "void";

/**
 * The form fields, seeded on the closed -> open transition only. Seeding happens during
 * render so the first open frame already shows the seeded values. `initialValue` is
 * recomputed from the live snapshot every render, so seeding whenever it changes would let
 * a rename from another window overwrite the name the user is part-way through typing.
 */
function useSpaceEditorFields(
  open: boolean,
  mode: SpaceEditorMode,
  initialValue: SpaceEditorValue | undefined,
  defaultIcon: SpaceIconValue,
) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<SpaceIconValue>(defaultIcon);
  /**
   * In create mode the icon tracks the name (`suggestSpaceIcon`) until the user taps
   * the grid, which pins their choice. Editing starts pinned: a rename must never
   * silently swap an icon someone already chose.
   */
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
  /** Names already taken by another Space (or by Void), which this one may not collide with. */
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
    // Deferred a frame: the dialog moves focus itself on open, so selecting the name
    // has to happen after that lands or it is immediately undone. Matches PickerPanelShell.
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
        ? // Deliberately not "a space with this name": the taken name may be Void's, which
          // is not a space, and either way the user's next move is the same.
          t("workspace:spaceNameTaken")
        : null;
  // An empty field is a starting point, not a mistake — only speak up once there is input.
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
          {/* The error sits outside the label on purpose: text inside a wrapping label
              becomes part of the field's accessible name, so nesting it here would have
              the field announce itself as "Name A space with this name already exists."
              and then repeat the message as its description. */}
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
                // The icon follows the name until the user pins one from the grid.
                if (!iconPinned) setIcon(suggestSpaceIcon(event.target.value));
              }}
              onKeyDown={(event) => {
                // keyCode 229: Safari reports the composition-ending Enter after `isComposing` clears.
                if (event.nativeEvent.isComposing) return;
                if (event.keyCode === 229) return;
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
              // The grid reflows between 10 and 5 columns, so the icons are driven as one
              // linear radio group: either axis steps to the neighbouring icon and selects it.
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
                    // Roving tabindex: the whole grid is one tab stop.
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
