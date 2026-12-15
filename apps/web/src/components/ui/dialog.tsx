"use client";

import { withPortalContainer } from "./portalContainer";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Button, dialogActionButtonClassName } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useTranslation } from "~/i18n";

const DialogCreateHandle = DialogPrimitive.createHandle;

const Dialog = DialogPrimitive.Root;

const DialogPortal = withPortalContainer(DialogPrimitive.Portal);

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogBackdrop({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      className={cn(
        "fixed inset-0 z-50 bg-black/60 transition-all duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      data-slot="dialog-backdrop"
      {...props}
    />
  );
}

function DialogViewport({ className, ...props }: DialogPrimitive.Viewport.Props) {
  return (
    <DialogPrimitive.Viewport
      className={cn(
        "fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4",
        className,
      )}
      data-slot="dialog-viewport"
      {...props}
    />
  );
}

/**
 * Single dialog surface: a fully opaque popover fill, a generously rounded shell,
 * and a soft lift shadow — mirrors the command-palette / composer aesthetic.
 * Dialogs have no backdrop blur, so a translucent fill reads muddy over the dark
 * backdrop; keep this surface opaque. */
const dialogPopupClassName =
  "-translate-y-[calc(1.25rem*var(--nested-dialogs))] relative row-start-2 flex max-h-full min-h-0 w-full min-w-0 max-w-lg scale-[calc(1-0.1*var(--nested-dialogs))] flex-col rounded-3xl border border-[color:var(--color-border-light)] bg-popover text-[var(--color-text-foreground)] shadow-[0_16px_50px_-12px_rgba(0,0,0,0.34)] dark:shadow-[0_16px_50px_-12px_rgba(0,0,0,0.7)] opacity-[calc(1-0.1*var(--nested-dialogs))] transition-[scale,opacity,translate] duration-200 ease-in-out will-change-transform data-nested:data-ending-style:translate-y-8 data-nested:data-starting-style:translate-y-8 data-nested-dialog-open:origin-top data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0";

// Capsule-shaped buttons (class contains `rounded-full`) keep their own pill
// geometry in footers, so they are excluded from the sizing override.
const dialogFooterButtonSlotSelector =
  "[&_[data-slot=button]:not([class*='size-9']):not([class*='size-8']):not([class*='size-7']):not([class*='rounded-full'])]";

const dialogFooterButtonClassName = dialogActionButtonClassName
  .split(/\s+/)
  .filter(Boolean)
  .map((className) => `${dialogFooterButtonSlotSelector}:${className.replace(/!/g, "\\!")}`)
  .join(" ");

/** Capsule footer actions (CreateProjectDialog, remote handoff): a quiet dismiss beside a
 * `prominent` primary. Pass `shape="capsule"` with the secondary so the footer override skips it. */
const dialogCapsuleSecondaryButtonClassName = "px-4 text-ui-lg sm:text-ui-lg";
const dialogCapsulePrimaryButtonClassName =
  "px-4 text-ui-lg transition-opacity hover:scale-100 sm:text-ui-lg";

/** Shared label style for form fields inside dialogs (SpaceEditorDialog, CreateProjectDialog). */
const dialogFieldLabelClassName = "text-ui-sm font-medium text-muted-foreground";

const dialogPanelFieldClassName =
  "[&_[data-slot=textarea-control]]:min-h-24 [&_[data-slot=textarea-control]_[data-slot=textarea]]:px-2.5 [&_[data-slot=textarea-control]_[data-slot=textarea]]:py-2";

/** Edge-to-edge surface for full-window flows (the first-run onboarding). */
const dialogFullScreenPopupClassName =
  "row-start-1 h-full max-h-none w-full max-w-none rounded-none border-0 shadow-none dark:shadow-none";

function DialogPopup({
  className,
  children,
  showCloseButton: showCloseButtonProp,
  bottomStickOnMobile: bottomStickOnMobileProp,
  fullScreen = false,
  backdropClassName,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  bottomStickOnMobile?: boolean;
  /** Fill the whole window instead of floating a centered card. */
  fullScreen?: boolean;
  /** Restyles the scrim, for a surface with its own (SynMate's lighter one). */
  backdropClassName?: string;
}) {
  const { t } = useTranslation();

  const showCloseButton = showCloseButtonProp ?? true;
  const bottomStickOnMobile = !fullScreen && (bottomStickOnMobileProp ?? true);
  return (
    <DialogPortal>
      <DialogBackdrop className={backdropClassName} />
      <DialogViewport
        className={cn(
          fullScreen && "grid-rows-1 p-0",
          bottomStickOnMobile && "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
        )}
      >
        <DialogPrimitive.Popup
          className={cn(
            dialogPopupClassName,
            fullScreen && dialogFullScreenPopupClassName,
            bottomStickOnMobile &&
              "max-sm:max-w-none max-sm:rounded-none max-sm:border-x-0 max-sm:border-t max-sm:border-b-0 max-sm:opacity-[calc(1-min(var(--nested-dialogs),1))] max-sm:data-ending-style:translate-y-4 max-sm:data-starting-style:translate-y-4",
            className,
          )}
          data-slot="dialog-popup"
          {...props}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              aria-label={t("common:app_close")}
              className="absolute end-2 top-2"
              render={<Button size="icon-sm" variant="ghost" />}
            >
              <XIcon />
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Popup>
      </DialogViewport>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 px-4 pt-4 pb-2 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-1",
        className,
      )}
      data-slot="dialog-header"
      {...props}
    />
  );
}

function DialogFooter({
  className,
  variant: variantProp,
  ...props
}: React.ComponentProps<"div"> & {
  variant?: "default" | "bare";
}) {
  const variant = variantProp ?? "default";
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        dialogFooterButtonClassName,
        variant === "default" &&
          "px-4 py-3 in-[[data-slot=dialog-panel]]:px-0 in-[[data-slot=dialog-panel]]:pb-0",
        variant === "bare" &&
          "px-4 pt-3 pb-4 in-[[data-slot=dialog-panel]]:px-0 in-[[data-slot=dialog-panel]]:pb-0",
        className,
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      className={cn("font-heading font-semibold text-lg leading-tight", className)}
      data-slot="dialog-title"
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      className={cn("text-muted-foreground text-ui leading-snug", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

function DialogPanel({
  className,
  scrollFade: scrollFadeProp,
  ...props
}: React.ComponentProps<"div"> & { scrollFade?: boolean }) {
  const scrollFade = scrollFadeProp ?? true;
  return (
    <ScrollArea scrollFade={scrollFade}>
      <div
        className={cn(
          "px-4 pb-4 pt-1 in-[[data-slot=dialog-popup]:has([data-slot=dialog-header])]:pt-0 in-[[data-slot=dialog-popup]:has(>[data-slot=dialog-footer])]:pb-3",
          dialogPanelFieldClassName,
          className,
        )}
        data-slot="dialog-panel"
        {...props}
      />
    </ScrollArea>
  );
}

export {
  dialogCapsulePrimaryButtonClassName,
  dialogCapsuleSecondaryButtonClassName,
  dialogFieldLabelClassName,
  dialogFooterButtonClassName,
  DialogCreateHandle,
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogBackdrop,
  DialogPopup,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogViewport,
};
