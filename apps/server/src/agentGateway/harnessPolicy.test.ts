import { assert, describe, it } from "@effect/vitest";
import { AUTOMATION_AUTHORING_GUIDANCE } from "./automationAuthoringGuidance.ts";

import {
  renderSynaraHarnessPolicy,
  SYNARA_HARNESS_POLICY_MARKER,
  takeSynaraHarnessPolicyForProviderSession,
  takeSynaraHarnessPolicyTextPartForProviderSession,
  takeSynaraHarnessPolicyForSession,
} from "./harnessPolicy.ts";

describe("Synara harness policy", () => {
  it("defers duplicate automation authoring text while preserving tool routing and run rules", () => {
    const inline = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    const deferred = renderSynaraHarnessPolicy({
      gatewayControlAvailable: true,
      automationAuthoring: "tool-descriptions",
    });
    assert.equal(deferred, inline.replace(`${AUTOMATION_AUTHORING_GUIDANCE}\n`, ""));
    assert.include(deferred, "synara_create_automation");
    assert.include(deferred, "synara_view_automation");
    assert.include(deferred, "synara_report_automation_result");
    assert.include(deferred, "fastInterval: true only when the user explicitly accepts");
  });

  it("never advertises gateway mutation to providers without scoped MCP", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });
    assert.include(policy, "Synara MCP control is unavailable");
    assert.notInclude(policy, "synara_write_artifact");
    assert.include(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: true }),
      "synara_write_artifact",
    );
    assert.notInclude(policy, "Use synara_create_threads for each exact batch");
  });

  it("delivers a private host-context block once per provider session", () => {
    const state: { harnessPolicyDelivered?: boolean } = {};
    assert.include(
      takeSynaraHarnessPolicyForSession(state, { gatewayControlAvailable: true }) ?? "",
      "<synara_host_context>",
    );
    assert.isNull(takeSynaraHarnessPolicyForSession(state, { gatewayControlAvailable: true }));

    const partState: { harnessPolicyDelivered?: boolean } = {};
    const input = { provider: "cursor", scopedGatewayConnectionAvailable: true } as const;
    assert.include(
      takeSynaraHarnessPolicyTextPartForProviderSession(partState, input)?.text ?? "",
      SYNARA_HARNESS_POLICY_MARKER,
    );
    assert.isNull(takeSynaraHarnessPolicyTextPartForProviderSession(partState, input));
  });

  it("keeps OpenCode and Pi identity-only until scoped setup succeeds", () => {
    for (const provider of ["opencode", "pi"] as const) {
      const text =
        takeSynaraHarnessPolicyForProviderSession(
          {},
          { provider, scopedGatewayConnectionAvailable: false },
        ) ?? "";
      assert.include(text, SYNARA_HARNESS_POLICY_MARKER, provider);
      assert.include(text, "Synara MCP control is unavailable", provider);
      assert.notInclude(text, "Use synara_create_threads for each exact batch", provider);
    }
  });

  it("tells every session that Mermaid fences render as diagrams", () => {
    for (const gatewayControlAvailable of [true, false] as const) {
      const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable });
      assert.include(policy, "Mermaid fences render as diagrams");
      assert.include(policy, "50,000 characters");
      assert.include(policy, "invalid or oversized diagrams fall back to their source");
    }
  });

  it("keeps the gateway policy below its prompt budget", () => {
    assert.isAtMost(renderSynaraHarnessPolicy({ gatewayControlAvailable: true }).length, 6_250);
    assert.isAtMost(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: true, inlineVisuals: true }).length,
      6_380,
    );
  });

  it("points to synara_show_visual only when the session can call it", () => {
    const visualLine = "call synara_show_visual and place its block in your reply";
    const sites = renderSynaraHarnessPolicy({ gatewayControlAvailable: true, inlineVisuals: true });
    assert.include(sites, "website=local");
    assert.include(sites, "website=share");
    assert.notInclude(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: true, inlineVisuals: false }),
      "synara_show_visual",
    );
    assert.include(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: true, inlineVisuals: true }),
      visualLine,
    );
    assert.notInclude(renderSynaraHarnessPolicy({ gatewayControlAvailable: true }), visualLine);
    assert.notInclude(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: false, inlineVisuals: true }),
      visualLine,
    );
  });

  it("withholds device guidance from sessions with no gateway control", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });

    assert.notInclude(policy, "device_list");
    assert.notInclude(policy, "device_describe_ui");
  });

  it("includes Computer tool guidance only when the session can use Computer", () => {
    for (const gatewayControlAvailable of [true, false] as const) {
      for (const enableComputerControl of [true, false, undefined] as const) {
        const policy = renderSynaraHarnessPolicy({
          gatewayControlAvailable,
          ...(enableComputerControl === undefined ? {} : { enableComputerControl }),
        });
        const scope = `${gatewayControlAvailable}/${enableComputerControl}`;
        if (gatewayControlAvailable && enableComputerControl === true) {
          assert.include(policy, "## Synara computer use", scope);
          assert.include(policy, "The computer_* tools are live on this session", scope);
        } else {
          assert.notInclude(policy, "## Synara computer use", scope);
          assert.notInclude(policy, "computer_", scope);
          assert.notInclude(policy, "turn Computer control on in Settings", scope);
        }
      }
    }
  });
});

it("adds Computer guidance only for an explicitly enabled scoped session across all providers", () => {
  const providers = [
    "codex",
    "claudeAgent",
    "cursor",
    "grok",
    "droid",
    "devin",
    "opencode",
    "pi",
    "antigravity",
    "mistralVibe",
  ] as const;
  for (const provider of providers) {
    const off = takeSynaraHarnessPolicyForProviderSession(
      {},
      { provider, scopedGatewayConnectionAvailable: true },
    );
    const explicitOff = takeSynaraHarnessPolicyForProviderSession(
      { enableComputerControl: false },
      { provider, scopedGatewayConnectionAvailable: true },
    );
    assert.strictEqual(off, explicitOff);
    assert.notInclude(off ?? "", "## Synara computer use");
    assert.notInclude(off ?? "", "computer_", provider);
    const state = { enableComputerControl: true };
    const on =
      takeSynaraHarnessPolicyForProviderSession(state, {
        provider,
        scopedGatewayConnectionAvailable: true,
      }) ?? "";
    assert.equal(on.split("## Synara computer use").length - 1, 1, provider);
    assert.include(on, "never replay it");
    assert.isNull(
      takeSynaraHarnessPolicyForProviderSession(state, {
        provider,
        scopedGatewayConnectionAvailable: true,
      }),
    );
    assert.notInclude(
      takeSynaraHarnessPolicyForProviderSession(
        { enableComputerControl: true },
        { provider, scopedGatewayConnectionAvailable: false },
      ) ?? "",
      "## Synara computer use",
    );
  }
});
