import type { ProviderKind } from "@synara/contracts";
import { createFileRoute, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { Suspense, lazy, useEffect, useRef, useState } from "react";

import { XIcon } from "~/lib/icons";

import { useAppSettings } from "../appSettings";
import { APP_VERSION } from "../branding";
import { RouteInsetSurface } from "../components/RouteInsetSurface";
import { IconButton } from "../components/ui/icon-button";
const LazyReleaseHistoryDialog = lazy(() => import("../components/ReleaseHistoryDialog"));
import { SidebarHeaderNavigationControls } from "../components/SidebarHeaderNavigationControls";
import {
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_PADDING_X_CLASS,
} from "../components/chat/chatHeaderControls";
import {
  CHAT_CONTENT_CARD_CLASS_NAME,
  CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
} from "../components/chat/composerPickerStyles";
import { SettingsComputerPicker } from "../components/hosts/ComputerPicker";
import {
  AdvancedSettingsPanel,
  KeybindingsFileSettingsSection,
} from "../components/settings/AdvancedSettingsPanel";
import { AccountsSettingsPanel } from "../components/settings/accounts/AccountsSettingsPanel";
import { ComputerSettingsPanel } from "../components/settings/ComputerSettingsPanel";
import { ConnectionsSettingsPanel } from "../components/settings/ConnectionsSettingsPanel";
import { ArchivedSettingsPanel } from "../components/settings/ConversationStorageSettingsPanels";
import {
  AppSnapSettingsPanel,
  NotificationsSettingsPanel,
} from "../components/settings/DesktopSettingsPanels";
import { ExternalMcpSettingsPanel } from "../components/settings/ExternalMcpSettingsPanel";
import {
  KeyboardShortcutsResetButton,
  KeyboardShortcutsSettingsPanel,
} from "../components/settings/KeyboardShortcutsSettingsPanel";
import { McpConnectorsSettingsPanel } from "../components/settings/McpConnectorsSettingsPanel";
import { ModelsSettingsPanel } from "../components/settings/ModelsSettingsPanel";
import { ProfileSettingsPanel } from "../components/settings/ProfileSettingsPanel";
import { ProvidersSettingsPanel } from "../components/settings/providers/ProvidersSettingsPanel";
import { QuickChatSettingsPanel } from "../components/settings/QuickChatSettingsPanel";
import { SkillsSettingsPanel } from "../components/settings/SkillsSettingsPanel";
import { UsageSettingsPanel } from "../components/settings/UsageSettingsPanel";
import { AboutSettingsView } from "../components/settings/views/AboutSettingsView";
import { AppearanceSettingsView } from "../components/settings/views/AppearanceSettingsView";
import { ChatsSettingsView } from "../components/settings/views/ChatsSettingsView";
import { GeneralSettingsView } from "../components/settings/views/GeneralSettingsView";
import { LayoutSettingsView } from "../components/settings/views/LayoutSettingsView";
import { PrivacySettingsView } from "../components/settings/views/PrivacySettingsView";
import { UsageLimitSettingsSection } from "../components/settings/views/UsageLimitSettingsSection";
import { StorageSettingsPanel } from "../components/settings/StorageSettingsPanel";
import { WorktreeDefaultsSection } from "../components/settings/views/WorktreeDefaultsSection";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useDesktopTopBarTrafficLightGutterClassName } from "../hooks/useDesktopTopBarGutter";
import { useSettingsRestoreDefaults } from "../hooks/useSettingsRestoreDefaults";
import { useTranslation } from "../i18n";
import { ACCOUNT_BILLING_ENABLED } from "../lib/accountBillingFlag";
import { useSettingsComputerRoute } from "../lib/hosts/settingsComputer";
import { readWorkspaceFrame } from "../lib/hosts/workspaceFrame";
import { ResetIcon } from "../lib/icons";
import { MatesSettingsPanel } from "../components/mates/settings/MatesSettingsPanel";
import { cn } from "../lib/utils";
import { isProviderKind } from "../providerOrdering";
import {
  normalizeSettingsSection,
  providerAccountsSectionId,
  SETTINGS_NAV_ITEMS,
} from "../settingsNavigation";
import { SETTINGS_PAGE_BACKGROUND_CLASS_NAME } from "../settingsPanelStyles";

function SettingsRoute() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const redirecting = useSettingsComputerRoute(normalizeSettingsSection(search.section), search);
  return redirecting ? null : <SettingsRouteView />;
}

function SettingsRouteView() {
  const { t } = useTranslation();
  const isController = !readWorkspaceFrame();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const activeSection = normalizeSettingsSection(routeSearch.section);
  const settingsTarget = typeof routeSearch.target === "string" ? routeSearch.target : null;
  const settingsProviderTarget =
    typeof routeSearch.provider === "string" && isProviderKind(routeSearch.provider)
      ? routeSearch.provider
      : null;
  const settingsAccountTarget =
    activeSection === "accounts" && typeof routeSearch.account === "string"
      ? routeSearch.account
      : null;
  const activeSectionItem = SETTINGS_NAV_ITEMS.find((item) => item.id === activeSection)!;
  const navigate = useNavigate();
  const router = useRouter();
  const closeSettings = () => {
    if (window.history.length > 1) {
      router.history.back();
    } else {
      void navigate({ to: "/" });
    }
  };
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const openAccount = (instanceId: string | null) => {
    void navigate({
      to: "/settings",
      search: (previous) => ({
        ...previous,
        section: "accounts",
        account: instanceId ?? undefined,
        provider: undefined,
        target: undefined,
      }),
    });
  };
  const manageAccounts = (provider: ProviderKind) => {
    void navigate({
      to: "/settings",
      search: (previous) => ({
        ...previous,
        section: "accounts",
        account: undefined,
        provider: undefined,
        target: providerAccountsSectionId(provider),
      }),
    });
  };

  const { settings, defaults, updateSettings, updateSettingsAndWait, resetSettings } =
    useAppSettings();
  const desktopTopBarTrafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const [releaseHistoryOpen, setReleaseHistoryOpen] = useState(false);

  const { changedSettingLabels, restoreDefaults, resetEpoch } = useSettingsRestoreDefaults({
    settings,
    defaults,
    updateSettings,
    resetSettings,
  });

  const binding = { settings, defaults, updateSettings };

  useEffect(() => {
    if (settingsTarget) return;
    contentScrollRef.current?.scrollTo({ top: 0 });
  }, [settingsAccountTarget, settingsTarget]);

  useEffect(() => {
    if (!settingsTarget) return;
    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById(settingsTarget)
        ?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeSection, settingsTarget]);

  const billingEnabled = ACCOUNT_BILLING_ENABLED;

  const renderRouteOwnedPanel = () => {
    switch (activeSection) {
      case "general":
        return <GeneralSettingsView {...binding} />;
      case "appearance":
        return <AppearanceSettingsView {...binding} />;
      case "layout":
        return <LayoutSettingsView {...binding} />;
      case "behavior":
        return <ChatsSettingsView {...binding} />;
      case "quickChat":
        return <QuickChatSettingsPanel {...binding} />;
      case "privacy":
        return <PrivacySettingsView />;
      case "about":
        return <AboutSettingsView onOpenReleaseHistory={() => setReleaseHistoryOpen(true)} />;
      case "storage":
        return (
          <StorageSettingsPanel
            defaults={isController ? <WorktreeDefaultsSection {...binding} /> : null}
          />
        );
      case "shortcuts":
        return (
          <div className="space-y-6">
            <KeyboardShortcutsSettingsPanel />
            <KeybindingsFileSettingsSection resetEpoch={resetEpoch} />
          </div>
        );
      case "profile":
        return <ProfileSettingsPanel />;
      case "skills":
        return <SkillsSettingsPanel />;
      case "mates":
        return <MatesSettingsPanel />;
      case "usage":
        return (
          <UsageSettingsPanel
            key={settingsTarget ?? ""}
            billingEnabled={billingEnabled && isController}
            target={settingsTarget}
            overviewExtra={<UsageLimitSettingsSection {...binding} />}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div
      className={cn(
        CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
        SETTINGS_PAGE_BACKGROUND_CLASS_NAME,
        CHAT_CONTENT_CARD_CLASS_NAME,
      )}
    >
      <RouteInsetSurface surfaceClassName={SETTINGS_PAGE_BACKGROUND_CLASS_NAME}>
        {/* Absolute, not a header row, so it never shifts the centered content; the drag-region lets the frameless Windows window move. */}
        <div
          className={cn(
            "drag-region absolute inset-x-0 top-0 z-10 flex items-center",
            CHAT_SURFACE_HEADER_PADDING_X_CLASS,
            CHAT_SURFACE_HEADER_HEIGHT_CLASS,
            desktopTopBarTrafficLightGutterClassName,
          )}
        >
          <div className="pointer-events-auto">
            <SidebarHeaderNavigationControls />
          </div>
          <div className="pointer-events-auto ml-auto">
            <IconButton
              label={t("common:app_close")}
              tooltip={t("common:app_close")}
              tooltipSide="bottom"
              onClick={closeSettings}
            >
              <XIcon />
            </IconButton>
          </div>
        </div>
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
          <div ref={contentScrollRef} className="flex-1 overflow-y-auto">
            <div
              className={cn(
                "mx-auto w-full px-6 py-8",
                activeSection === "storage"
                  ? "max-w-5xl"
                  : activeSection === "connectors" || activeSection === "usage"
                    ? "max-w-4xl"
                    : activeSection === "profile"
                      ? "max-w-3xl"
                      : "max-w-2xl",
              )}
            >
              <SettingsComputerPicker section={activeSection} />
              {activeSection !== "profile" ? (
                <div className="mb-8 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h1 className="flex items-center gap-2 text-xl font-medium tracking-tight text-foreground">
                      {t(activeSectionItem.label)}
                      {activeSectionItem.badge ? (
                        <Badge
                          variant="outline"
                          className="rounded-full px-2 font-normal tracking-normal text-muted-foreground"
                        >
                          {t(activeSectionItem.badge)}
                        </Badge>
                      ) : null}
                    </h1>
                    <p className="mt-1.5 text-ui leading-relaxed text-muted-foreground">
                      {t(activeSectionItem.description)}
                    </p>
                  </div>
                  {activeSection === "shortcuts" ? (
                    <KeyboardShortcutsResetButton />
                  ) : isController ? (
                    <Button
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      disabled={changedSettingLabels.length === 0}
                      onClick={() => void restoreDefaults()}
                    >
                      <ResetIcon className="size-3.5" />
                      {t("settings:advanced_restoreDefaults")}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {renderRouteOwnedPanel()}
              {/* These workflow owners stay mounted so drafts, request guards and pending mutations keep route lifetime. */}
              <div className="contents">
                <NotificationsSettingsPanel
                  active={activeSection === "notifications"}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                />
                <AppSnapSettingsPanel
                  active={activeSection === "appsnap"}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                />
                <ComputerSettingsPanel
                  active={activeSection === "computer"}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                />
                <ArchivedSettingsPanel active={activeSection === "archived"} />
                <ModelsSettingsPanel
                  active={activeSection === "models"}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                  resetEpoch={resetEpoch}
                />
                <AccountsSettingsPanel
                  active={activeSection === "accounts"}
                  accountId={settingsAccountTarget}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                  updateSettingsAndWait={updateSettingsAndWait}
                  onOpenAccount={openAccount}
                />
                <ProvidersSettingsPanel
                  active={activeSection === "providers"}
                  providerTarget={settingsProviderTarget}
                  settings={settings}
                  defaults={defaults}
                  updateSettings={updateSettings}
                  updateSettingsAndWait={updateSettingsAndWait}
                  resetEpoch={resetEpoch}
                  onManageAccounts={manageAccounts}
                />
                <McpConnectorsSettingsPanel active={activeSection === "connectors"} />
                <ExternalMcpSettingsPanel active={activeSection === "integrations"} />
                <ConnectionsSettingsPanel
                  active={activeSection === "connections"}
                  billingEnabled={billingEnabled}
                />
                <AdvancedSettingsPanel
                  active={activeSection === "advanced"}
                  resetEpoch={resetEpoch}
                />
              </div>
            </div>
          </div>
        </div>
        {/* Mounted at route level so the dialog portal is not clipped by the content wrapper's overflow. */}
        {releaseHistoryOpen ? (
          <Suspense fallback={null}>
            <LazyReleaseHistoryDialog
              open={releaseHistoryOpen}
              onOpenChange={setReleaseHistoryOpen}
              defaultExpandedVersion={APP_VERSION}
            />
          </Suspense>
        ) : null}
      </RouteInsetSurface>
    </div>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  component: SettingsRoute,
});
