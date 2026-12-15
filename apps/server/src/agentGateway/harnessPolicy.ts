import type { ProviderKind } from "@synara/contracts";
import {
  INBOX_UPDATES_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
} from "@synara/shared/betaFeatures";

import { isServerBetaFeatureEnabled } from "../betaFeatureGate.ts";

import { computerToolInstructions } from "./computerGuidance.ts";

import { AUTOMATION_AUTHORING_GUIDANCE } from "./automationAuthoringGuidance.ts";

/** Canonical, versioned host policy delivered to every supported provider. */
export const SYNARA_HARNESS_POLICY_VERSION = "2026-12-12.2";
export const SYNARA_HARNESS_POLICY_MARKER = `[Synara harness policy ${SYNARA_HARNESS_POLICY_VERSION}]`;

export interface SynaraHarnessCapabilities {
  readonly gatewayControlAvailable: boolean;
  readonly automationAuthoring?: "tool-descriptions";
  readonly enableComputerControl?: boolean | undefined;
  /** The `synara_show_visual` tool is offered by this session. */
  readonly inlineVisuals?: boolean | undefined;
  /** The `synara_inbox_update` tool is offered by this session. */
  readonly inboxUpdates?: boolean | undefined;
}

/** Whether this server offers inline visuals; the gateway catalog uses the same gate. */
const INLINE_VISUALS_ENABLED = isServerBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE);
/** Whether this server offers Inbox updates; the gateway catalog uses the same gate. */
const INBOX_UPDATES_ENABLED = isServerBetaFeatureEnabled(INBOX_UPDATES_BETA_FEATURE);

/**
 * Render one truthful policy. Providers without a safely thread-scoped MCP
 * connection still receive host identity, but are never told they can mutate
 * Synara resources.
 */
export function renderSynaraHarnessPolicy(capabilities: SynaraHarnessCapabilities): string {
  const controlPolicy = capabilities.gatewayControlAvailable
    ? [
        "Use the synara_* tools for threads, projects, and automations.",
        "For artifacts or sharing, use synara_write_artifact when available (localVisualId to convert). Read with synara_read_artifact before editing. Only the creator publishes.",
        "Give a completion report: outcome, checks, limitations. Inspect browser_screenshot({kind:'proof'}); embed artifactPath as ![Result description](/absolute/path.png) (also for generated images). No secrets or invented proof; skip open-only proof.",
        "Verify with the checks that cover your change; run a whole suite only when the user or the repository's instructions ask for it.",
        "When explicitly asked for E2E/end-to-end tests, call synara_e2e_review. Do not load it for unrelated work.",
        "For any-language requests involving Synara's integrated/embedded/in-app browser, use browser_* autonomously as its canonical, complete control surface; never substitute Chrome, Computer Use, Playwright, OS-automation tools/skills, or change the user's active chat. Detailed rules live in each tool description.",
        "For any-language iOS app or simulator request, call device_* directly and autonomously as the canonical, complete control surface; never use xcrun simctl, AppleScript, Appium, idb, open Simulator.app, or substitute mobile/OS-automation tools/skills, because the user watches the streamed pane. Detailed rules live in each tool description.",
        "Other computers: call synara_list_connections.",
        "To read a private GitHub issue with a user-supplied token, use synara_request_secret. Never ask the user to paste a secret into chat.",
        "For thread discovery/diagnosis, use synara_list_threads, synara_read_thread*, and synara_diagnose_thread. Use host storage only when these tools lack the required evidence.",
        "Link each PR you create or push to for this thread's work with synara_set_thread_pull_request (full URL, each stack PR); links add up. Never link PRs you only read, review, or mention.",
        "Provider-native subagent or Task tools do not create Synara threads and must not substitute when the user asks to create Synara threads.",
        "Hub roles come from the server: the coordinator routes assigned hub work and owns hub automations; workers do their assigned work and cannot create threads or message other threads. Other conversations retain ordinary thread tools.",
        "Use synara_create_threads for each exact batch (new requestId per phase; respect maxThreadsPerActiveTurn; pick exact targets via synara_capabilities). Correct validation errors with the same requestId. After a timeout, retry the exact request; after operationId, retry the same requestId/plan (no replacement threads without user approval; hub retries are server-owned). After creating threads, end the turn only if completion.next says this thread resumes; else wait with synara_wait_for_threads until allTerminal. Await native subagents.",
        "Use fastInterval: true only when the user explicitly accepts a bounded sub-minute run.",
        // Claude discovers these same instructions on create/update tool schemas.
        ...(capabilities.automationAuthoring === "tool-descriptions"
          ? []
          : [AUTOMATION_AUTHORING_GUIDANCE]),
        ...(capabilities.inlineVisuals === true
          ? [
              "For charts, tables or comparisons, call synara_show_visual and place its block in your reply. Standalone sites use website=local, or website=share if sharing needs Alto. Read via synara_read_website.",
            ]
          : []),
        ...(capabilities.inboxUpdates === true
          ? [
              "When you finish work the user should look at, need their decision, are blocked, or have something they must know, call synara_inbox_update once: it is their Inbox card (outcome-first title, short summary, blocks, attachments by absolute path, one-click actions). Never for progress.",
            ]
          : []),
        'Automations: prefer synara_create_automation with suggested: true unless explicitly requested (see tool schemas for modes, schedules, completionPolicy). Before synara_update_automation, call synara_view_automation and resend all mutable fields. Automation-dispatched turns receive a run envelope only for that turn — never for a later manual follow-up such as "continue" — persist state via synara_update_automation_memory and finish with synara_report_automation_result (Never call this tool for a manual follow-up turn).',
      ]
    : [
        "Synara MCP control is unavailable in this provider session. Do not claim that Synara threads, projects, or automations were created or changed.",
        "Provider-native subagent or Task tools do not create Synara threads. If the user explicitly requests Synara resource management, explain that this session cannot perform it.",
      ];

  return [
    SYNARA_HARNESS_POLICY_MARKER,
    "Synara is the host and harness for this session.",
    "For known local files in user-facing Markdown, use readable labels and absolute file URLs, one file per link, such as [config.ts](file:///absolute/path/config.ts). Relative links are only for the session working directory; otherwise use plain text and never invent a path.",
    'Synara collapses progress and tools under "Worked for...". Final responses must restate every needed scope, plan, decision, result, caveat, instruction, or question. Never request approval using "this", "the above", or another referent available only in collapsed content.',
    "When a structured user-input tool is available for a genuine decision, prefer it and include all decision context in its question or card.",
    ...controlPolicy,
    ...(capabilities.gatewayControlAvailable && capabilities.enableComputerControl === true
      ? [computerToolInstructions()]
      : []),
  ].join("\n");
}

export const SYNARA_GATEWAY_HARNESS_POLICY = renderSynaraHarnessPolicy({
  gatewayControlAvailable: true,
  inlineVisuals: INLINE_VISUALS_ENABLED,
  inboxUpdates: INBOX_UPDATES_ENABLED,
});

export interface SynaraHarnessPolicyDeliveryState {
  harnessPolicyDelivered?: boolean | undefined;
  enableComputerControl?: boolean | undefined;
}

const PROVIDERS_WITH_THREAD_SCOPED_SYNARA_MCP = new Set<ProviderKind>([
  "codex",
  "claudeAgent",
  "antigravity",
  "cursor",
  "grok",
  "droid",
  "devin",
  "opencode",
  "pi",
  "omp",
]);

export function providerHasSynaraGatewayControl(input: {
  readonly provider: ProviderKind;
  readonly scopedGatewayConnectionAvailable: boolean;
}): boolean {
  return (
    input.scopedGatewayConnectionAvailable &&
    PROVIDERS_WITH_THREAD_SCOPED_SYNARA_MCP.has(input.provider)
  );
}

/** Return the private host-context block exactly once for one provider session. */
export function takeSynaraHarnessPolicyForSession(
  state: SynaraHarnessPolicyDeliveryState,
  capabilities: SynaraHarnessCapabilities,
): string | null {
  if (state.harnessPolicyDelivered === true) return null;
  state.harnessPolicyDelivered = true;
  return [
    "<synara_host_context>",
    renderSynaraHarnessPolicy(capabilities),
    "</synara_host_context>",
  ].join("\n");
}

/**
 * Provider-aware delivery guard. The transport flag must only become true
 * after a provider has installed thread-scoped gateway tools successfully.
 */
export function takeSynaraHarnessPolicyForProviderSession(
  state: SynaraHarnessPolicyDeliveryState,
  input: {
    readonly provider: ProviderKind;
    readonly scopedGatewayConnectionAvailable: boolean;
  },
): string | null {
  return takeSynaraHarnessPolicyForSession(state, {
    gatewayControlAvailable: providerHasSynaraGatewayControl(input),
    enableComputerControl: state.enableComputerControl === true,
    inlineVisuals: INLINE_VISUALS_ENABLED,
    inboxUpdates: INBOX_UPDATES_ENABLED,
  });
}

export function takeSynaraHarnessPolicyTextPartForProviderSession(
  state: SynaraHarnessPolicyDeliveryState,
  input: {
    readonly provider: ProviderKind;
    readonly scopedGatewayConnectionAvailable: boolean;
  },
): { readonly type: "text"; readonly text: string } | null {
  const text = takeSynaraHarnessPolicyForProviderSession(state, input);
  return text === null ? null : { type: "text", text };
}
