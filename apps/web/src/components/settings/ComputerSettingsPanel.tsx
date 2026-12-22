import { readExecutionContext } from "~/lib/hosts/executionContext";
import { REMOTE_NATIVE_UNAVAILABLE } from "@synara/shared/remoteCapabilities";

import {
  COMPUTER_HYPRLAND_BACKEND,
  COMPUTER_KWIN_BACKEND,
  COMPUTER_MAC_BACKEND,
  COMPUTER_NESTED_KWIN_BACKEND,
  COMPUTER_RELEASE_CONTROL_HOTKEY,
  COMPUTER_RELEASE_HOTKEY_BACKENDS,
  type ComputerCapabilities,
  type ComputerPermission,
} from "@synara/contracts";
import {
  COMPUTER_PERMISSION_KINDS,
  computerPermissionSetupMessage,
  missingComputerAppSnapPermissions,
} from "@synara/shared/computerGrants";
import {
  computerPermissionSetupSupported,
  readLocalComputerPermissionBridge,
} from "~/lib/computerProvisioning";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_AGENT_CURSOR_COLOR_MODE,
  normalizeCursorHexColor,
  type AgentCursorColorMode,
  type AppSettingsBinding,
  type ComputerPreviewSize,
} from "~/appSettings";
import type { DesktopAppSnapSettingsPane, DesktopAppSnapState } from "@synara/contracts";
import {
  computerReconnectsNote,
  computerStatusNeedsSetup,
  resolveComputerAvailabilityView,
} from "~/components/ComputerPanel.logic";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { useProvisionComputer } from "~/hooks/useProvisionComputer";
import { useRefreshOnWindowReturn } from "~/hooks/useRefreshOnWindowReturn";
import {
  AppSnapPermissionSection,
  COMPUTER_PERMISSION_PANES,
  useAppSnapPermissionGuideBridge,
} from "./AppSnapPermissionSection";
import {
  COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS,
  computerStatusQueryOptions,
} from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import { SettingResetButton, SettingsSegmentedControl } from "./SettingControls";
import { SettingsCard, SettingsRow, SettingsSectionShell } from "./SettingsPanelPrimitives";
import { ComputerGettingStarted } from "./ComputerGettingStarted";
import { ComputerAuditHistorySection } from "./ComputerAuditHistorySection";
import { useTranslation, t } from "~/i18n";

const EMPTY_PERMISSIONS: readonly ComputerPermission[] = [];

const BACKEND_DISPLAY_NAMES: Record<string, string> = {
  [COMPUTER_KWIN_BACKEND]: "KWin plugin (KDE)",
  [COMPUTER_HYPRLAND_BACKEND]: "Hyprland plugin",
  [COMPUTER_NESTED_KWIN_BACKEND]: "Isolated agent desktop (nested KWin)",
  [COMPUTER_MAC_BACKEND]: "macOS desktop",
  cua: "Cua 0.28.2",
  fake: "Test backend",
};

const CAPABILITY_LABELS: ReadonlyArray<{
  readonly key: keyof ComputerCapabilities;
  readonly label: string;
}> = [
  { key: "capture", label: "settings:screenCapture2" },
  { key: "input", label: "common:input" },
  { key: "windows", label: "settings:windowListing" },
  { key: "windowBounds", label: "settings:windowGeometry" },
  { key: "stacking", label: "settings:stackingOrder" },
  { key: "focus", label: "settings:keyboardFocus" },
  { key: "raise", label: "settings:windowRaising" },
  { key: "clipboard", label: "settings:clipboard" },
  { key: "ghostCursor", label: "settings:ghostCursor" },
];

/** captureAvailable is live health: a backend can advertise capture yet be unable to take a frame without the OS grant. */
function capabilitySummary(
  capabilities: ComputerCapabilities,
  captureAvailable: boolean,
  translate: typeof t = t,
): string {
  const enabled = CAPABILITY_LABELS.filter(
    (entry) => capabilities[entry.key] && (entry.key !== "capture" || captureAvailable),
  ).map((entry) => translate(entry.label));
  return enabled.length > 0 ? enabled.join(", ") : translate("common:none");
}

function CursorColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();

  const [draft, setDraft] = useState(value);
  const [followedValue, setFollowedValue] = useState(value);
  if (followedValue !== value) {
    setFollowedValue(value);
    setDraft(value);
  }
  const resolved = normalizeCursorHexColor(value);
  const draftIsValid = draft.trim() === "" || normalizeCursorHexColor(draft) !== "";
  return (
    <label className="flex items-center gap-2">
      <span className="w-7 shrink-0 text-ui text-muted-foreground">{label}</span>
      <span
        aria-hidden
        data-swatch={resolved || "stock"}
        className={cn(
          "size-4 shrink-0 rounded-full border border-[color:var(--color-border)]",
          !resolved && "bg-transparent",
        )}
        style={resolved ? { backgroundColor: resolved } : undefined}
      />
      <Input
        size="sm"
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          if (next.trim() === "") {
            onChange("");
            return;
          }
          const normalized = normalizeCursorHexColor(next);
          if (normalized) onChange(normalized);
        }}
        onBlur={() => setDraft(value)}
        placeholder={t("settings:rrggbb")}
        maxLength={7}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("settings:color", { value0: label })}
        aria-invalid={!draftIsValid}
        className="w-24"
      />
    </label>
  );
}

export function ComputerSettingsPanel(props: AppSettingsBinding & { readonly active: boolean }) {
  return readExecutionContext()?.remote ? (
    props.active ? (
      <p className="text-ui text-muted-foreground">
        {REMOTE_NATIVE_UNAVAILABLE} {t("settings:returnToThisComputerForPermissions")}
      </p>
    ) : null
  ) : (
    <LocalComputerSettingsPanel {...props} />
  );
}

function LocalComputerSettingsPanel({
  settings,
  defaults,
  updateSettings,
  active,
}: AppSettingsBinding & { readonly active: boolean }) {
  const { t } = useTranslation();

  const statusQuery = useQuery({
    ...computerStatusQueryOptions(),
    enabled: active,
    refetchInterval: active ? COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS : false,
  });

  const status = statusQuery.data;
  const [appSnapState, setAppSnapState] = useState<DesktopAppSnapState | null>(null);
  const [guidePane, setGuidePane] = useState<DesktopAppSnapSettingsPane | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const localPermissionBridge = readLocalComputerPermissionBridge();
  const hasNativePermissionSetup =
    localPermissionBridge !== null && computerPermissionSetupSupported(appSnapState);
  const nativePermissionSetupError =
    hasNativePermissionSetup && appSnapState?.permissionSetupErrorCode
      ? appSnapState.message
      : null;
  const refreshPermissionState = useCallback(() => {
    const bridge = readLocalComputerPermissionBridge();
    if (!bridge) return;
    void bridge
      .getState(COMPUTER_PERMISSION_KINDS)
      .then((next) => setAppSnapState(next))
      .catch(() => undefined);
  }, []);
  useRefreshOnWindowReturn(() => {
    void statusQuery.refetch({ cancelRefetch: false });
    refreshPermissionState();
  }, active);

  // Panel-level because hooks above the `!active` return stay mounted while hidden, so a dismissed coach still clears the pane.
  useAppSnapPermissionGuideBridge({
    permissionKinds: COMPUTER_PERMISSION_KINDS,
    onStateChange: setAppSnapState,
    onGuidePaneChange: setGuidePane,
  });

  useEffect(() => {
    const bridge = readLocalComputerPermissionBridge();
    if (!bridge || !active) return;
    let disposed = false;
    const unsubscribe = bridge.onState((state) => {
      if (!disposed) setAppSnapState(state);
    });
    void bridge
      .getState(COMPUTER_PERMISSION_KINDS)
      .then((next) => {
        if (!disposed) setAppSnapState(next);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [active]);
  const nativeMissingPermissions =
    hasNativePermissionSetup && appSnapState
      ? missingComputerAppSnapPermissions(appSnapState)
      : EMPTY_PERMISSIONS;
  const missingPermissions =
    nativeMissingPermissions.length > 0
      ? nativeMissingPermissions
      : status?.availability.kind === "permission-required"
        ? status.availability.missing
        : EMPTY_PERMISSIONS;
  const grantsConfirmed =
    hasNativePermissionSetup &&
    appSnapState !== null &&
    nativePermissionSetupError === null &&
    nativeMissingPermissions.length === 0;
  const availability =
    nativeMissingPermissions.length > 0 && status?.availability.kind === "available"
      ? {
          kind: "permission-required" as const,
          missing: nativeMissingPermissions,
          buildSignature: "unknown" as const,
          message: computerPermissionSetupMessage(nativeMissingPermissions, "unknown"),
        }
      : status?.availability;
  const setup = useProvisionComputer({ missing: missingPermissions });

  if (!active) return null;

  const availabilityView = statusQuery.isError
    ? {
        kind: "blocked" as const,
        title: t("computer:computerStatusIsUnavailable"),
        description:
          statusQuery.error instanceof Error && statusQuery.error.message
            ? statusQuery.error.message
            : t("settings:theServerCouldNotBeReached"),
      }
    : resolveComputerAvailabilityView(availability, status?.health, grantsConfirmed);
  const backend =
    status?.availability.kind === "available" ? (status.availability.backend ?? null) : null;
  const health = status?.health;
  // Only a visible plugin-backed desktop may promise the emergency release; no other backend binds it and nested sessions never hear the keys.
  const capabilitiesDescription =
    backend === "cua" && status?.capabilities.input === false
      ? t("settings:thisBackendCanObserveDesktopWindowsButNativeDesktop")
      : backend === COMPUTER_MAC_BACKEND || backend === "cua"
        ? t("settings:theAgentSharesYourMacDesktopAndWorksIn")
        : backend !== null &&
            COMPUTER_RELEASE_HOTKEY_BACKENDS.includes(backend) &&
            status?.capabilities.visibleDesktop === true
          ? t("settings:theAgentSharesTheComputerDescribedByThisBackend", {
              value0: COMPUTER_RELEASE_CONTROL_HOTKEY,
            })
          : t("settings:theAgentDrivesItsOwnSeatSoYourCursor");
  /** Screen capture is granted separately from input; unavailable means unproven (offer Set up), blocked means a running helper that cannot see. */
  const captureUnavailable = health?.captureAvailable === false;
  const captureBlocked = captureUnavailable && health?.status === "connected";
  const localPlatformUnsupported =
    localPermissionBridge !== null && appSnapState !== null && appSnapState.platform !== "macos";
  const needsSetup =
    !localPlatformUnsupported &&
    (nativePermissionSetupError !== null ||
      nativeMissingPermissions.length > 0 ||
      computerStatusNeedsSetup(status, grantsConfirmed));
  const healthNotes = [computerReconnectsNote(health)].filter(
    (note): note is string => note !== null,
  );
  const showAttentionRow =
    nativePermissionSetupError !== null ||
    availabilityView.kind === "ready" ||
    availabilityView.kind === "blocked" ||
    (availabilityView.kind === "checking" && (needsSetup || health?.status === "reconnecting"));
  const attentionTitle = nativePermissionSetupError
    ? t("settings:computerPermissionSetupNeedsAttention")
    : captureBlocked
      ? t("settings:screenCaptureIsNotAllowedYet")
      : availabilityView.title;
  const attentionDescription =
    nativePermissionSetupError ??
    (captureBlocked
      ? backend === COMPUTER_MAC_BACKEND
        ? t("settings:theAgentCanActOnTheDesktopButCannot2")
        : t("settings:theAgentCanActOnTheDesktopButCannot")
      : availabilityView.description);
  const attentionTone = cn(
    "size-2 shrink-0 rounded-full",
    nativePermissionSetupError
      ? "bg-red-500"
      : availabilityView.kind === "ready"
        ? "bg-emerald-500"
        : availabilityView.kind === "checking"
          ? "animate-pulse bg-amber-500"
          : captureBlocked
            ? "bg-amber-500"
            : "bg-red-500",
  );
  const attentionAction =
    needsSetup && !statusQuery.isError ? (
      <Button size="sm" variant="outline" disabled={setup.isPending} onClick={setup.provision}>
        {setup.isPending ? t("computer:settingUp") : t("computer:setUp")}
      </Button>
    ) : statusQuery.isError ? (
      <Button
        size="sm"
        variant="outline"
        disabled={statusQuery.isFetching}
        onClick={() => {
          void statusQuery.refetch();
          refreshPermissionState();
        }}
      >
        {statusQuery.isFetching ? t("settings:checking") : t("settings:checkAgain")}
      </Button>
    ) : null;
  const cursorColorMode = settings.agentCursorColorMode ?? DEFAULT_AGENT_CURSOR_COLOR_MODE;
  const cursorColorsDirty =
    cursorColorMode !== (defaults.agentCursorColorMode ?? DEFAULT_AGENT_CURSOR_COLOR_MODE) ||
    (settings.agentCursorFillColor ?? "") !== (defaults.agentCursorFillColor ?? "") ||
    (settings.agentCursorRimColor ?? "") !== (defaults.agentCursorRimColor ?? "");
  const previewDirty =
    settings.autoOpenComputerPane !== defaults.autoOpenComputerPane ||
    settings.computerPreviewSize !== defaults.computerPreviewSize;

  return (
    <div className="space-y-6">
      <SettingsSectionShell
        id="setting-computer-control"
        title="settings:computerControl"
        action={
          <div className="flex items-center gap-1.5">
            {settings.computerControlEnabled !== defaults.computerControlEnabled ? (
              <SettingResetButton
                label={t("settings:computerControl2")}
                onClick={() =>
                  updateSettings({ computerControlEnabled: defaults.computerControlEnabled })
                }
              />
            ) : null}
            <Switch
              checked={settings.computerControlEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ computerControlEnabled: Boolean(checked) })
              }
              aria-label={t("settings:letTheAgentUseTheDesktopInAnyChat")}
            />
          </div>
        }
      >
        <p className="px-2 text-ui text-muted-foreground">
          {t("settings:enableComputerByDefaultInAnyChatLeaveThis")}
        </p>
        <SettingsCard>
          {showAttentionRow ? (
            <SettingsRow
              title={
                <span className="flex items-center gap-2">
                  <span aria-hidden className={attentionTone} />
                  {attentionTitle}
                </span>
              }
              description={attentionDescription}
              status={[setup.note, ...healthNotes].filter(Boolean).join(" ") || undefined}
              control={attentionAction}
            />
          ) : null}
          <SettingsRow
            id="setting-cursor-colors"
            title="settings:cursorColors"
            description="settings:theAgentPointerFollowsYourThemeAccentByDefault"
            resetAction={
              cursorColorsDirty ? (
                <SettingResetButton
                  label={t("settings:cursorColors2")}
                  onClick={() =>
                    updateSettings({
                      agentCursorColorMode:
                        defaults.agentCursorColorMode ?? DEFAULT_AGENT_CURSOR_COLOR_MODE,
                      agentCursorFillColor: defaults.agentCursorFillColor ?? "",
                      agentCursorRimColor: defaults.agentCursorRimColor ?? "",
                    })
                  }
                />
              ) : null
            }
            control={
              <SettingsSegmentedControl<AgentCursorColorMode>
                value={cursorColorMode}
                onValueChange={(value) => updateSettings({ agentCursorColorMode: value })}
                options={[
                  { value: "stock", label: t("settings:stock") },
                  { value: "custom", label: t("settings:schedule_custom") },
                ]}
                ariaLabel={t("settings:agentCursorColors")}
              />
            }
          >
            {cursorColorMode === "custom" ? (
              <div className="flex flex-col gap-2 pt-3 sm:flex-row sm:gap-4">
                <CursorColorField
                  label={t("settings:fill")}
                  value={settings.agentCursorFillColor ?? ""}
                  onChange={(value) => updateSettings({ agentCursorFillColor: value })}
                />
                <CursorColorField
                  label={t("settings:rim")}
                  value={settings.agentCursorRimColor ?? ""}
                  onChange={(value) => updateSettings({ agentCursorRimColor: value })}
                />
              </div>
            ) : null}
          </SettingsRow>
          {/* Visible-desktop backends default to stills-only since a second cursor on the user's screen is worse than none, but the preview is wanted. */}
          <SettingsRow
            id="setting-preview"
            title="workspace:settings_gitToastPreview"
            description="settings:showTheLivePreviewTheFirstTimeAnAgent"
            resetAction={
              previewDirty ? (
                <SettingResetButton
                  label={t("computer:preview")}
                  onClick={() =>
                    updateSettings({
                      autoOpenComputerPane: defaults.autoOpenComputerPane,
                      computerPreviewSize: defaults.computerPreviewSize,
                    })
                  }
                />
              ) : null
            }
            control={
              <div className="flex w-full items-center gap-3 sm:w-auto sm:justify-end">
                <Switch
                  checked={settings.autoOpenComputerPane}
                  onCheckedChange={(checked) =>
                    updateSettings({ autoOpenComputerPane: Boolean(checked) })
                  }
                  aria-label={t("settings:showTheComputerPreviewAutomaticallyWhenAnAgentDrives")}
                />
                <SettingsSegmentedControl<ComputerPreviewSize>
                  value={settings.computerPreviewSize}
                  onValueChange={(value) => updateSettings({ computerPreviewSize: value })}
                  options={[
                    { value: "compact", label: t("settings:densityOptions_compact") },
                    { value: "large", label: t("settings:large") },
                  ]}
                  ariaLabel={t("settings:inChatComputerPreviewSize")}
                />
              </div>
            }
          />
        </SettingsCard>
      </SettingsSectionShell>

      <ComputerGettingStarted appSnapAvailable={hasNativePermissionSetup} />
      <ComputerAuditHistorySection />

      <SettingsSectionShell
        title="settings:nav_advanced"
        action={
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <DisclosureChevron open={advancedOpen} />
            {advancedOpen ? t("chat:hide") : t("chat:show")}
          </Button>
        }
      >
        <DisclosureRegion open={advancedOpen}>
          <div className="flex flex-col gap-4">
            {hasNativePermissionSetup && appSnapState ? (
              <AppSnapPermissionSection
                panes={COMPUTER_PERMISSION_PANES}
                permissionKinds={COMPUTER_PERMISSION_KINDS}
                feature="Computer control"
                state={appSnapState}
                onStateChange={setAppSnapState}
                guidePane={guidePane}
                onGuidePaneChange={setGuidePane}
                showRecheck={false}
              />
            ) : null}
            <SettingsCard>
              {status && availabilityView.kind === "ready" ? (
                <SettingsRow
                  id="setting-desktop-abilities"
                  title="settings:desktopAbilities"
                  description={capabilitiesDescription}
                  status={`${backend ? (BACKEND_DISPLAY_NAMES[backend] ?? backend) : "No backend"} · ${capabilitySummary(status.capabilities, !captureBlocked, t)}`}
                />
              ) : null}
            </SettingsCard>
          </div>
        </DisclosureRegion>
      </SettingsSectionShell>
    </div>
  );
}
