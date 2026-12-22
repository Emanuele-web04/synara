import { useNavigate } from "@tanstack/react-router";
import {
  Menu,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import {
  SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME,
  SidebarContextMenuIcon,
} from "~/components/sidebarContextMenuStyles";
import { SidebarIconButton } from "~/components/SidebarIconButton";
import { appRailButtonClassName } from "~/components/AppRail";
import { ProfileAvatar } from "@synara/profile-ui/avatar";
import {
  ArrowUpCircleIcon,
  ExternalLinkIcon,
  GlobeIcon,
  SettingsIcon,
  UsageGaugeIcon,
  UserIcon,
} from "~/lib/icons";
import { openExternalLink } from "~/lib/linkChips";
import { isMacPlatform } from "~/lib/utils";
import { useAccount } from "~/hooks/useAccount";
import { t, useTranslation } from "~/i18n";
import { accountInitial, profileShareUrl } from "~/lib/accountLogic";
import { PROFILE_AVATAR_COLORS } from "~/components/profile/useProfileAvatarColor";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { useSynaraPlan } from "../settings/BillingSettingsPanel";
import { useAccountDialogStore } from "./accountDialogStore";
import { signOutWithToast } from "./signOutWithToast";

const DEFAULT_MENU_AVATAR_COLOR = PROFILE_AVATAR_COLORS[0] ?? "#22c55e";

function settingsShortcutLabel(): string {
  return isMacPlatform(navigator.platform) ? "⌘," : "Ctrl+,";
}

export function AccountFooterControl() {
  const account = useAccount();
  if (account.me) return <SignedInFooter />;
  // A read that has not answered is not a sign-out; the local sign-in menu made a slow launch network look like a lost session.
  if (!account.signedOut)
    return (
      <AccountStatusUnknownFooter
        unavailable={account.statusUnavailable === true}
        retry={() => void account.refetchStatus?.()}
      />
    );
  return <SignedOutFooter />;
}

function AccountStatusUnknownFooter({
  unavailable,
  retry,
}: {
  readonly unavailable: boolean;
  readonly retry: () => void;
}) {
  const label = unavailable ? "Account unavailable" : "Checking your account";

  return (
    <Menu>
      <SidebarIconButton
        render={<MenuTrigger />}
        icon={UserIcon}
        iconClassName="size-5"
        label={label}
        className={appRailButtonClassName(false)}
      />
      <ComposerPickerMenuPopup side="right" align="end" className="w-64 min-w-64">
        <MenuGroup>
          <div className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="text-ui font-medium text-foreground">{label}</span>
            <span className="text-ui-sm leading-snug text-muted-foreground">
              {unavailable
                ? t("common:synaraCouldNotCheckYourSignInStatus")
                : t("common:reachingYourAccount")}
            </span>
          </div>
          {unavailable ? (
            <div className="px-2 pt-1 pb-1.5">
              <MenuItem
                className="w-full justify-center rounded-lg border border-transparent bg-primary text-primary-foreground data-highlighted:bg-primary/90 data-highlighted:text-primary-foreground"
                onClick={retry}
              >
                {t("common:retryNow")}
              </MenuItem>
            </div>
          ) : null}
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <AccountSettingsMenuItem />
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

function SignedInFooter() {
  const account = useAccount();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openSignIn = useAccountDialogStore((state) => state.openSignIn);
  const plan = useSynaraPlan();
  const me = account.me;
  if (!me) return null;

  // Only a known non-Alto plan swaps Usage for the upgrade; an unknown plan keeps Usage so nothing flickers.
  const offerAlto = plan !== null && !plan.granted && readWorkspaceFrame() === undefined;

  const profile = me.profile ?? null;
  const publicUrl = profileShareUrl(profile, me.publicProfileAvailable);
  const displayName = profile?.displayName ?? me.name;
  const avatarColor = profile?.avatarColor ?? DEFAULT_MENU_AVATAR_COLOR;
  // With a profile its avatarUrl is the single source of truth; pre-onboarding the provider picture is the best available image.
  const avatarImage = profile ? (profile.avatarUrl ?? null) : (me.image ?? null);

  return (
    <Menu>
      <SidebarIconButton
        render={<MenuTrigger />}
        icon={UserIcon}
        label={t("common:accountDisplayname", { displayName })}
        tooltip={displayName}
        tooltipSide="right"
        className={appRailButtonClassName(false)}
      >
        <ProfileAvatar
          initials={accountInitial(displayName)}
          color={avatarColor}
          image={avatarImage}
          className="size-7 shrink-0"
          textClassName="text-ui-xs"
        />
      </SidebarIconButton>
      <ComposerPickerMenuPopup side="right" align="end" className="w-64 min-w-64">
        <MenuGroup>
          <div className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="truncate text-ui font-medium text-foreground">{displayName}</span>
            <span className="truncate text-ui-sm text-muted-foreground">
              {profile ? `@${profile.handle} · ${me.email}` : me.email}
            </span>
          </div>
          {/* The workspace row is absent: switching is not shipped and one always-checked row reads as a selector that goes nowhere. */}
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          {offerAlto ? (
            <MenuItem className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME} onClick={plan.open}>
              <SidebarContextMenuIcon icon={ArrowUpCircleIcon} />
              <span>{t("common:account_upgradeToAlto")}</span>
            </MenuItem>
          ) : (
            <MenuItem
              className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
              onClick={() => void navigate({ to: "/settings", search: { section: "usage" } })}
            >
              <SidebarContextMenuIcon icon={UsageGaugeIcon} />
              <span>{t("common:usage")}</span>
            </MenuItem>
          )}
          {profile ? (
            publicUrl ? (
              <MenuItem
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => openExternalLink(publicUrl)}
              >
                <SidebarContextMenuIcon icon={ExternalLinkIcon} />
                <span>{t("common:account_viewPublicProfile")}</span>
              </MenuItem>
            ) : (
              <MenuItem
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => void navigate({ to: "/settings", search: { section: "profile" } })}
              >
                <SidebarContextMenuIcon icon={GlobeIcon} />
                <span>{t("common:account_makeYourProfilePublic")}</span>
              </MenuItem>
            )
          ) : (
            <MenuItem className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME} onClick={openSignIn}>
              <SidebarContextMenuIcon icon={ExternalLinkIcon} />
              <span>{t("common:finishSettingUp")}</span>
            </MenuItem>
          )}
          <MenuItem
            className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
            onClick={() => void navigate({ to: "/settings", search: { section: "connections" } })}
          >
            <SidebarContextMenuIcon icon={GlobeIcon} />
            <span>{t("common:connections")}</span>
          </MenuItem>
          <AccountSettingsMenuItem />
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          {/* Sign-out also unlinks this machine's host (ADR 0015): its key leaves the directory and other devices' sessions to it end. */}
          <MenuItem variant="destructive" onClick={() => void signOutWithToast(account)}>
            <span>{t("common:signOut")}</span>
          </MenuItem>
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

function SignedOutFooter() {
  const openSignIn = useAccountDialogStore((state) => state.openSignIn);

  return (
    <Menu>
      <SidebarIconButton
        render={<MenuTrigger />}
        icon={UserIcon}
        iconClassName="size-5"
        label={t("common:signIn")}
        tooltip={t("common:signIn")}
        tooltipSide="right"
        className={appRailButtonClassName(false)}
      />
      <ComposerPickerMenuPopup side="right" align="end" className="w-64 min-w-64">
        <MenuGroup>
          <div className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="text-ui font-medium text-foreground">
              {t("common:youreInLocalMode")}
            </span>
            <span className="text-ui-sm leading-snug text-muted-foreground">
              {t("common:signInToSyncYourProfileAndWorkspace")}
            </span>
          </div>
          <div className="px-2 pt-1 pb-1.5">
            <MenuItem
              className="w-full justify-center rounded-lg border border-transparent bg-primary text-primary-foreground data-highlighted:bg-primary/90 data-highlighted:text-primary-foreground"
              onClick={openSignIn}
            >
              {t("common:signIn")}
            </MenuItem>
          </div>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <AccountSettingsMenuItem />
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

function AccountSettingsMenuItem() {
  const navigate = useNavigate();
  return (
    <MenuItem
      className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
      onClick={() => void navigate({ to: "/settings" })}
    >
      <SidebarContextMenuIcon icon={SettingsIcon} />
      <span>{t("common:settings")}</span>
      <MenuShortcut>{settingsShortcutLabel()}</MenuShortcut>
    </MenuItem>
  );
}
