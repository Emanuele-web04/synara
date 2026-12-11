import type { DesktopSafariAccessInfo } from "@synara/contracts";
import { SettingsIcon } from "~/lib/icons";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Key01Icon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { AnnouncementSheetPopup } from "./AnnouncementSheet";
import { DIALOG_HERO_ITEM_SHADOW_CLASS_NAME, DialogHeroLink } from "./DialogHeroBand";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { useTranslation } from "~/i18n";
import { settleAttempt } from "~/lib/settle";

const OPEN_EVENT = "synara:safari-access-setup";
const SAFARI_ICON_SRC = "/app-icons/safari.png";
const SYNARA_ICON_SRC = "/app-icons/dark.png";

const STATUS = {
  settingsOpened: "System Settings is open. Once Synara is switched on, quit and reopen it.",
  appRevealed: "Synara is selected in Finder. Drag it into the Full Disk Access list.",
  openFailed: "Couldn't open it automatically. It lives in System Settings › Privacy & Security.",
} as const;

function useSafariAccessInfo() {
  const [info, setInfo] = useState<DesktopSafariAccessInfo | null>(null);
  useEffect(() => {
    let disposed = false;
    const bridge = window.desktopBridge?.safariAccess;
    const request = bridge ? bridge.getInfo() : Promise.resolve({ supported: false } as const);
    void request
      .then((value) => {
        if (!disposed) setInfo(value);
      })
      .catch(() => {
        if (!disposed) setInfo({ supported: false });
      });
    return () => {
      disposed = true;
    };
  }, []);
  return info;
}

export function SafariAccessSetupButton() {
  const { t } = useTranslation();

  const info = useSafariAccessInfo();
  if (!info?.supported) return null;
  return (
    <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}>
      <SettingsIcon className="size-4" />
      {t("onboarding:safariImportSetup")}
    </Button>
  );
}

/**
 * Opens only when the user asks for it from Settings › Privacy; it never shows at
 * startup. Full Disk Access is reported per launch by the desktop process that reads
 * Safari's cookies.
 */
export function SafariAccessOnboarding() {
  const { t } = useTranslation();

  const info = useSafariAccessInfo();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    const show = () => {
      setStatus(null);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, show);
    return () => {
      generation.current++;
      window.removeEventListener(OPEN_EVENT, show);
    };
  }, []);

  const close = () => {
    generation.current++;
    setBusy(false);
    setStatus(null);
    setOpen(false);
  };
  const run = async (action: "openSettings" | "revealApp") => {
    if (busy) return;
    const request = ++generation.current;
    setBusy(true);
    await settleAttempt(
      async () => {
        const opened = await window.desktopBridge?.safariAccess?.[action]();
        if (request !== generation.current) return;
        setStatus(
          opened
            ? action === "openSettings"
              ? STATUS.settingsOpened
              : STATUS.appRevealed
            : STATUS.openFailed,
        );
      },
      () => {
        if (request === generation.current) setStatus(STATUS.openFailed);
      },
      () => {
        if (request === generation.current) setBusy(false);
      },
    );
  };

  return (
    <>
      <Dialog
        open={open && info?.supported === true}
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <AnnouncementSheetPopup
          hero={<SafariAccessScene />}
          title={t("onboarding:bringYourSafariLoginsAlong")}
          description={t("onboarding:synaraSBrowserCanPickUpSitesYouRe")}
          details={
            <div className="flex flex-col gap-3 pt-4">
              {info?.supported && info.fullDiskAccess === "granted" ? (
                <p className="text-ui leading-relaxed text-muted-foreground">
                  {t("onboarding:safariAccessGrantedPrefix")}{" "}
                  <span className="font-medium text-foreground">{info.appName}</span>
                  {t("onboarding:safariAccessGrantedSuffix")}
                </p>
              ) : info?.supported ? (
                <ol className="space-y-2.5 rounded-[14px] border border-border px-4 py-3.5 text-ui leading-relaxed">
                  <Step n={1}>
                    {t("onboarding:notification_open")}{" "}
                    <span className="font-medium text-foreground">
                      {t("onboarding:systemSettings")}
                    </span>{" "}
                    {t("onboarding:privacySecurityFullDiskAccess")}
                  </Step>
                  <Step n={2}>
                    {t("onboarding:switchOn")}{" "}
                    <span className="font-medium text-foreground">{info.appName}</span>.
                    {info.appPath ? (
                      <>
                        {" "}
                        {t("onboarding:notListed")}{" "}
                        <button
                          type="button"
                          disabled={busy}
                          title={info.appPath}
                          onClick={() => {
                            void run("revealApp");
                          }}
                          className="rounded-sm underline decoration-muted-foreground/40 underline-offset-[3px] transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                        >
                          {t("onboarding:showAppInFinder")}
                        </button>{" "}
                        {t("onboarding:andDragItIn")}
                      </>
                    ) : null}
                  </Step>
                  <Step n={3}>{t("onboarding:quitAndReopenSynara")}</Step>
                </ol>
              ) : null}

              <p className="text-center text-ui-sm leading-relaxed text-[var(--color-text-foreground-tertiary)]">
                {t("onboarding:fullDiskAccessIsABroadMacOSPermissionThat")}
              </p>

              {status ? (
                <p
                  role="status"
                  className="text-center text-ui leading-relaxed text-muted-foreground"
                >
                  {status}
                </p>
              ) : null}
            </div>
          }
          dismissLabel={t("common:notNow")}
          confirmLabel={t("onboarding:openSystemSettings")}
          confirmDisabled={busy}
          onDismiss={close}
          onConfirm={() => {
            void run("openSettings");
          }}
        />
      </Dialog>
    </>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-muted-foreground">
      <span
        aria-hidden
        className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-ui-sm font-medium tabular-nums text-muted-foreground"
      >
        {n}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** Safari's icon handing a key to Synara's, with the macOS switch that allows it. */
function SafariAccessScene() {
  const { t } = useTranslation();
  const appIconClassName = "size-14 select-none drop-shadow-[0_8px_16px_rgba(0,0,0,0.18)]";
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-3">
        <img
          src={SAFARI_ICON_SRC}
          alt=""
          draggable={false}
          className={cn(appIconClassName, "scene-float")}
        />
        <DialogHeroLink badge={<Key01Icon className="size-3.5" />} />
        <img
          src={SYNARA_ICON_SRC}
          alt=""
          draggable={false}
          className={cn(appIconClassName, "scene-float [animation-delay:-3s]")}
        />
      </div>
      <span
        className={cn(
          "flex items-center gap-2 rounded-full border border-border bg-popover py-1 ps-2.5 pe-1.5 text-ui-timestamp font-medium text-foreground",
          DIALOG_HERO_ITEM_SHADOW_CLASS_NAME,
        )}
      >
        {t("onboarding:safariHeroFullDiskAccess")}
        <span
          className="scene-switch-track flex h-3.5 w-6 items-center justify-end rounded-full bg-[#34c759] p-0.5"
          style={{ "--scene-switch-travel": "10px" } as CSSProperties}
        >
          <span
            className="scene-switch-knob size-2.5 rounded-full bg-white shadow-xs"
            style={{ "--scene-switch-travel": "10px" } as CSSProperties}
          />
        </span>
      </span>
    </div>
  );
}
