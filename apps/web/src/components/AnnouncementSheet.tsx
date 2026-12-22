import { useRef, type ReactNode } from "react";

import { useAnnouncementSheetSlot } from "./announcementSheetSlot";
import { DialogHeroBand } from "./DialogHeroBand";
import { XIcon } from "~/lib/icons";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { t } from "~/i18n";

const ACTION_BUTTON_CLASS_NAME = "flex-1 rounded-[10px] text-ui-lg sm:text-ui-lg";
const FEATURE_ACTION_BUTTON_CLASS_NAME = "min-w-28 px-5 text-ui-lg sm:text-ui-lg";

interface AnnouncementSheetContent {
  hero: ReactNode;
  title: ReactNode;
  description: ReactNode;
  details?: ReactNode;
  dismissLabel?: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  onDismiss: () => void;
  onConfirm: () => void;
}

export function AnnouncementSheetPopup(props: AnnouncementSheetContent) {
  const sheetRef = useRef<HTMLDivElement>(null);
  return (
    <DialogPopup
      showCloseButton={false}
      initialFocus={sheetRef}
      className="max-w-[420px] overflow-hidden rounded-[20px]"
    >
      {/* Initial focus goes here: the sheet opens unprompted at startup, and a ring on the dismiss button points at the wrong action. */}
      <div
        ref={sheetRef}
        tabIndex={-1}
        className="flex min-h-0 flex-col overflow-y-auto outline-none"
      >
        <DialogHeroBand>{props.hero}</DialogHeroBand>
        <div className="flex flex-col px-7 pt-5 pb-6">
          <DialogHeader className="items-center gap-1.5 p-0 text-center">
            <DialogTitle className="text-[19px] leading-tight">{props.title}</DialogTitle>
            <DialogDescription className="text-ui-lg leading-normal text-balance">
              {props.description}
            </DialogDescription>
          </DialogHeader>

          {props.details}

          <DialogFooter variant="bare" className="shrink-0 gap-2 p-0 pt-5">
            {props.dismissLabel !== undefined ? (
              <Button
                variant="secondary"
                className={ACTION_BUTTON_CLASS_NAME}
                onClick={props.onDismiss}
              >
                {props.dismissLabel}
              </Button>
            ) : null}
            <Button
              className={ACTION_BUTTON_CLASS_NAME}
              disabled={props.confirmDisabled}
              onClick={props.onConfirm}
            >
              {props.confirmLabel}
            </Button>
          </DialogFooter>
        </div>
      </div>
    </DialogPopup>
  );
}

export function FeatureAnnouncementPopup(props: AnnouncementSheetContent) {
  const sheetRef = useRef<HTMLDivElement>(null);
  return (
    <DialogPopup
      showCloseButton={false}
      initialFocus={sheetRef}
      className="max-w-[480px] overflow-hidden rounded-[20px]"
    >
      <div
        ref={sheetRef}
        tabIndex={-1}
        className="flex min-h-0 flex-col overflow-y-auto outline-none"
      >
        <div className="relative h-[268px] shrink-0 overflow-hidden">
          <div aria-hidden className="absolute inset-0">
            {props.hero}
          </div>
          <DialogClose
            aria-label={t("workspace:close")}
            className="absolute end-3 top-3 rounded-lg bg-white/25 text-neutral-900 ring-1 ring-white/55 ring-inset backdrop-blur-sm [:hover,[data-pressed]]:bg-white/45 [:hover,[data-pressed]]:text-neutral-900"
            render={<Button size="icon-xs" variant="ghost" />}
          >
            <XIcon />
          </DialogClose>
        </div>

        <div className="flex flex-col items-center px-10 pt-7 pb-8 text-center max-sm:px-6">
          <DialogHeader className="items-center gap-2 p-0">
            <DialogTitle className="text-[20px] leading-tight tracking-[-0.015em]">
              {props.title}
            </DialogTitle>
            <DialogDescription className="max-w-[380px] text-ui-lg leading-normal">
              {props.description}
            </DialogDescription>
          </DialogHeader>

          {props.details}

          <DialogFooter variant="bare" className="justify-center gap-3 p-0 pt-6 sm:justify-center">
            {props.dismissLabel !== undefined ? (
              <Button
                shape="capsule"
                size="lg"
                variant="subtle"
                className={FEATURE_ACTION_BUTTON_CLASS_NAME}
                onClick={props.onDismiss}
              >
                {props.dismissLabel}
              </Button>
            ) : null}
            <Button
              shape="capsule"
              size="lg"
              className={FEATURE_ACTION_BUTTON_CLASS_NAME}
              disabled={props.confirmDisabled}
              onClick={props.onConfirm}
            >
              {props.confirmLabel}
            </Button>
          </DialogFooter>
        </div>
      </div>
    </DialogPopup>
  );
}

export function AnnouncementSheet(
  props: AnnouncementSheetContent & {
    open: boolean;
    /** False holds the announcement slot without showing the sheet yet. */
    ready?: boolean;
    presentation?: "sheet" | "feature";
    handOffOnConfirm?: boolean;
    allowAfterHandOff?: boolean;
    waitForOnboarding?: boolean;
  },
) {
  const {
    open: wantsOpen,
    ready = true,
    presentation,
    handOffOnConfirm,
    allowAfterHandOff,
    waitForOnboarding,
    ...content
  } = props;
  const { open, handOff } = useAnnouncementSheetSlot(
    wantsOpen,
    allowAfterHandOff,
    waitForOnboarding,
  );
  const Popup = presentation === "feature" ? FeatureAnnouncementPopup : AnnouncementSheetPopup;
  return (
    <Dialog
      open={open && ready}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) props.onDismiss();
      }}
    >
      <Popup
        {...content}
        onConfirm={() => {
          if (handOffOnConfirm !== false) handOff();
          props.onConfirm();
        }}
      />
    </Dialog>
  );
}
