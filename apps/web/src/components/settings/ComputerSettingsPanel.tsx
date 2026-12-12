import { readExecutionContext } from "~/lib/hosts/executionContext";
import { REMOTE_NATIVE_UNAVAILABLE } from "@synara/shared/remoteCapabilities";
// FILE: ComputerSettingsPanel.tsx
// Purpose: Own the Computer use settings panel: one surface for the control toggle,
//          the honest attention-only status line, cursor colors, and the preview.
// Layer: Settings UI components
// Exports: ComputerSettingsPanel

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
import { computerPermissionPaneMessageKey } from "@synara/shared/computerGrants";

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

/** Stable identity, so the provision hook's toast copy is not rebuilt every render. */
const EMPTY_PERMISSIONS: readonly ComputerPermission[] = [];

const BACKEND_DISPLAY_NAMES: Record<string, string> = {
  [COMPUTER_KWIN_BACKEND]: "KWin plugin (KDE)",
  [COMPUTER_HYPRLAND_BACKEND]: "Hyprland plugin",
  [COMPUTER_NESTED_KWIN_BACKEND]: "Isolated agent desktop (nested KWin)",
  [COMPUTER_MAC_BACKEND]: "macOS desktop",
  cua: "Cua 0.28.2",
  fake: "Test backend",
};

/** Ordered to read as a sentence of abilities, most consequential first. */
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

/**
 * The abilities to read out. `captureAvailable` is live health, not a static
 * capability: a backend can advertise capture and still be unable to take a
 * frame because the OS has not granted it, and listing "screen capture" in that
 * state is the panel telling the user something the desktop cannot do.
 */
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

/**
 * One agent-cursor color field: a validated hex input and the swatch it
 * resolves to. Only a complete `#rrggbb` (or an intentional clear) commits to
 * settings, so a half-typed value never reaches the stored preference.
 */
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
  // Follow a committed value that landed from elsewhere (Reset, another
  // window) instead of stranding the field on the old draft. Adjusted during
  // render so the stale draft never paints.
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
        {REMOTE_NATIVE_UNAVAILABLE} Return to this computer to manage its permissions.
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
  // The macOS the copy must follow: pages are renamed by version, and a browser
  // tab has no version to trust, so the copy names no page there.
  const osVersion = typeof window === "undefined" ? undefined : window.desktopBridge?.systemVersion;

  const statusQuery = useQuery({
    ...computerStatusQueryOptions(),
    enabled: active,
    // Health can flip (reconnecting, recovered) while the panel is open.
    refetchInterval: active ? COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS : false,
  });

  const status = statusQuery.data;
  const [appSnapState, setAppSnapState] = useState<DesktopAppSnapState | null>(null);
  const [guidePane, setGuidePane] = useState<DesktopAppSnapSettingsPane | null>(null);
  // Advanced is details, not a default: the surface opens calm and stays that
  // way until the user asks for permissions, grants, and abilities.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // The native permission surface is the AppSnap helper: the same coach that
  // AppSnap's own settings drive, asked about the computer-use grant set.
  const localPermissionBridge = readLocalComputerPermissionBridge();
  const hasNativePermissionSetup =
    localPermissionBridge !== null && computerPermissionSetupSupported(appSnapState);
  const nativePermissionSetupError =
    hasNativePermissionSetup && appSnapState?.permissionSetupErrorCode
      ? appSnapState.message
      : null;
  // Returning from System Settings must re-pull both the server status and the
  // native grant snapshot — the toggle the user just flipped lives in the
  // second one.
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

  // Panel-level on purpose: hooks above the `!active` return stay mounted while
  // the surface is hidden, so a dismissed coach still clears the remembered
  // pane instead of resurrecting the guide on return.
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
  /**
   * The grants the OS is withholding, named. The availability message already
   * explains what to do; the attention row below names them, and the native
   * checklist in Advanced is the per-grant walkthrough.
   */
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
  // macOS itself says every grant is in place. This is what lets an idle
  // backend, which has checked nothing since launch, still show as ready.
  const grantsConfirmed =
    hasNativePermissionSetup &&
    appSnapState !== null &&
    nativePermissionSetupError === null &&
    nativeMissingPermissions.length === 0;
  // Idle status is intentionally side-effect-free. Fresh local grant evidence
  // can reveal setup needs without starting Computer or its input listener.
  const availability =
    nativeMissingPermissions.length > 0 && status?.availability.kind === "available"
      ? {
          kind: "permission-required" as const,
          missing: nativeMissingPermissions,
          buildSignature: "unknown" as const,
          message: computerPermissionSetupMessage(
            nativeMissingPermissions,
            "unknown",
            undefined,
            osVersion,
          ),
        }
      : status?.availability;
  // The same provision the chat's setup card runs, through the same hook: one
  // call in flight at a time whichever surface started it, and one account of
  // what happened. This surface keeps that account inline rather than as a
  // toast, because it has room for it and is where the user is already looking.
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
    : resolveComputerAvailabilityView(availability, status?.health, grantsConfirmed, osVersion);
  const backend =
    status?.availability.kind === "available" ? (status.availability.backend ?? null) : null;
  const health = status?.health;
  // How this backend shares the machine, in the user's terms. macOS is the one
  // backend with no seat of its own: it drives the desktop the human is looking
  // at. Elsewhere, the emergency release is a shortcut the compositor plugin
  // (KWin or Hyprland) registers with the compositor — no other backend binds
  // it, and a nested offscreen session never hears the human's keys, so only a
  // visible plugin-backed desktop may promise it.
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
  /**
   * Screen capture is granted separately from input on every backend that has a
   * permission model at all, so a desktop can be fully driveable and still
   * blind.
   *
   * The two readings differ on purpose. `captureUnavailable` is "nothing has
   * proved capture works", which is also true of a backend nobody has engaged
   * yet — enough to offer Set up, not enough to accuse the OS of refusing.
   * `captureBlocked` is the refusal itself: a helper that is running and still
   * cannot see. Only that one earns the warning, and without it the surface is
   * entirely green while every screenshot fails.
   */
  const captureUnavailable = health?.captureAvailable === false;
  const captureBlocked = captureUnavailable && health?.status === "connected";
  const localPlatformUnsupported =
    localPermissionBridge !== null && appSnapState !== null && appSnapState.platform !== "macos";
  // Shared with the chat's setup card, which asks the same question of the same
  // status after pressing the same server-side Set up.
  const needsSetup =
    !localPlatformUnsupported &&
    (nativePermissionSetupError !== null ||
      nativeMissingPermissions.length > 0 ||
      computerStatusNeedsSetup(status, grantsConfirmed));
  // The one counter worth carrying beside the status sentence; a last failure
  // is already the reconnect sentence, so it is not repeated here.
  const healthNotes = [computerReconnectsNote(health)].filter(
    (note): note is string => note !== null,
  );
  /**
   * One status row says whether the desktop is ready, connected, or needs the
   * user — a blocked backend, a missing grant, a screen-capture refusal, a
   * reconnect in flight, or a status query that failed. Only the last kind
   * carries an action, the one that fixes or rechecks it.
   */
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
  const capturePageKey = computerPermissionPaneMessageKey("screenRecording", osVersion);
  const attentionDescription =
    nativePermissionSetupError ??
    (captureBlocked
      ? backend === COMPUTER_MAC_BACKEND
        ? capturePageKey
          ? t("settings:theAgentCanActOnTheDesktopButCannot2", { value0: t(capturePageKey) })
          : t("settings:theAgentCanActOnTheDesktopButCannot3")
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
  // Stock is the default and stores no override; only an explicit Custom
  // choice can differ from the default state.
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
      {/* The whole surface: the toggle that turns desktop control on, the one
          attention row when the desktop cannot deliver, and the two
          preferences that shape a session. */}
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
          {/* The agent's on-screen pointer. Stock takes its body and halo from
              the theme accent; Custom can override the body and the rim. The
              app-level AgentCursorDesktopSync mirrors both to the desktop host. */}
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
          {/* On a backend that drives the visible desktop the pane defaults to
              stills-only (interactive mode stays off — a second cursor on the
              user's own screen is worse than none), but the preview itself is
              wanted: watching the agent's captured view inside the app is how a
              user follows background work in windows they are not looking at.
              One row owns both choices: whether it opens, and how big it is. */}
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

      {/* Details stay out of the way until asked for: the per-grant checklist
          the macOS helper drives and what this backend can actually do. */}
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
              // One permission section serves every surface; only the pane set
              // differs. The coach and settings deep links live in the shared
              // section, so Computer never grows a second guide stack. The
              // Recheck footer is off here: the attention row's Set up is this
              // panel's one check action.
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
