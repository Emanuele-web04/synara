// FILE: DevinDoctor.test.ts
// Purpose: Proves `devin doctor --json` parsing against the shape the CLI emits
//   and the health-impact mapping that decides provider readiness degradation.
// Layer: Provider ACP helper tests

import { describe, expect, it } from "vitest";

import {
  classifyDevinDoctorCheckStatus,
  devinDoctorHealthImpact,
  formatDevinDoctorCheckList,
  parseDevinDoctorJson,
  summarizeDevinDoctorReport,
  type DevinDoctorReport,
} from "./DevinDoctor.ts";

// Captured from `devin doctor --json` on devin 3000.15.14.
const REAL_HEALTHY_OUTPUT = `{
  "ok": true,
  "checks": [
    {
      "check": "custom subagent profiles",
      "status": "pass",
      "detail": "none configured"
    },
    {
      "check": "otel exporter environment",
      "status": "pass",
      "detail": "no unsupported OTEL_EXPORTER_OTLP_* variables set"
    },
    {
      "check": "otel export",
      "status": "pass",
      "detail": "off: no endpoint in the settings file or enforced by the team"
    }
  ]
}
`;

// Captured with OTEL_EXPORTER_OTLP_TRACES_ENDPOINT set, which the exporter ignores.
const REAL_WARNING_OUTPUT = `{
  "ok": true,
  "checks": [
    {
      "check": "custom subagent profiles",
      "status": "pass",
      "detail": "none configured"
    },
    {
      "check": "env OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
      "status": "warn",
      "code": "CFG006",
      "detail": "not supported by OTLP export; ignored"
    },
    {
      "check": "otel export",
      "status": "pass",
      "detail": "off: no endpoint in the settings file or enforced by the team"
    }
  ]
}
`;

describe("parseDevinDoctorJson", () => {
  it("parses the real healthy report", () => {
    const report = parseDevinDoctorJson(REAL_HEALTHY_OUTPUT);
    expect(report).toBeDefined();
    expect(report?.ok).toBe(true);
    expect(report?.checks).toHaveLength(3);
    expect(report?.checks[0]).toEqual({
      check: "custom subagent profiles",
      status: "pass",
      detail: "none configured",
    });
  });

  it("parses the optional check code", () => {
    const report = parseDevinDoctorJson(REAL_WARNING_OUTPUT);
    expect(report?.checks[1]).toEqual({
      check: "env OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
      status: "warn",
      code: "CFG006",
      detail: "not supported by OTLP export; ignored",
    });
  });

  it("tolerates leading and trailing whitespace around the document", () => {
    expect(parseDevinDoctorJson(`\n\n${REAL_HEALTHY_OUTPUT}\n`)?.ok).toBe(true);
  });

  it("returns undefined for empty, non-JSON and non-object output", () => {
    expect(parseDevinDoctorJson("")).toBeUndefined();
    expect(parseDevinDoctorJson("   \n  ")).toBeUndefined();
    expect(parseDevinDoctorJson("not json")).toBeUndefined();
    expect(parseDevinDoctorJson("[1,2,3]")).toBeUndefined();
    expect(parseDevinDoctorJson("null")).toBeUndefined();
    expect(parseDevinDoctorJson("{truncated")).toBeUndefined();
  });

  it("returns undefined when the text table is emitted instead of JSON", () => {
    const text =
      "pass  custom subagent profiles   none configured\n\n3 check(s): 3 passed, 0 warning(s), 0 failure(s)\n";
    expect(parseDevinDoctorJson(text)).toBeUndefined();
  });

  it("returns undefined when ok is not a boolean or checks is not an array", () => {
    expect(parseDevinDoctorJson(JSON.stringify({ ok: "true", checks: [] }))).toBeUndefined();
    expect(parseDevinDoctorJson(JSON.stringify({ ok: true }))).toBeUndefined();
    expect(parseDevinDoctorJson(JSON.stringify({ ok: true, checks: {} }))).toBeUndefined();
  });

  it("redacts secrets in check details before they can reach provider status messages", () => {
    const report = parseDevinDoctorJson(
      JSON.stringify({
        ok: false,
        checks: [
          {
            check: "auth environment",
            status: "fail",
            detail:
              "rejected Authorization: Bearer sk-live-secret-value-123 and WINDSURF_API_KEY=sk-other-secret-456",
            code: "AUTH001",
          },
          {
            check: "endpoint",
            status: "fail",
            detail: "unreachable https://user:supersecretpassword@api.example.test/v1",
          },
        ],
      }),
    );

    expect(report).toBeDefined();
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("sk-live-secret-value-123");
    expect(serialized).not.toContain("sk-other-secret-456");
    expect(serialized).not.toContain("supersecretpassword");
    expect(serialized).toContain("[REDACTED]");
    // Formatting downstream of the parse must never see the secret either.
    if (report) {
      const impact = devinDoctorHealthImpact(report);
      expect(JSON.stringify(impact)).not.toContain("sk-live-secret-value-123");
    }
  });

  it("drops malformed check entries without losing valid ones", () => {
    const report = parseDevinDoctorJson(
      JSON.stringify({
        ok: false,
        checks: [
          { check: "good", status: "fail", detail: "broken" },
          { status: "pass" },
          { check: "", status: "pass" },
          { check: "no-status" },
          "a string",
          null,
          { check: "also good", status: "pass" },
        ],
      }),
    );
    expect(report?.checks).toEqual([
      { check: "good", status: "fail", detail: "broken" },
      { check: "also good", status: "pass" },
    ]);
  });

  it("drops empty detail and code values", () => {
    const report = parseDevinDoctorJson(
      JSON.stringify({
        ok: true,
        checks: [{ check: "c", status: "pass", detail: "  ", code: "" }],
      }),
    );
    expect(report?.checks[0]).toEqual({ check: "c", status: "pass" });
  });

  it("returns undefined for oversized output", () => {
    const huge = `{"ok":true,"checks":[],"pad":"${"x".repeat(1024 * 1024)}`;
    expect(parseDevinDoctorJson(huge)).toBeUndefined();
  });
});

describe("classifyDevinDoctorCheckStatus", () => {
  it("recognizes the documented statuses case-insensitively", () => {
    expect(classifyDevinDoctorCheckStatus("pass")).toBe("pass");
    expect(classifyDevinDoctorCheckStatus("warn")).toBe("warn");
    expect(classifyDevinDoctorCheckStatus("fail")).toBe("fail");
    expect(classifyDevinDoctorCheckStatus("skip")).toBe("skip");
    expect(classifyDevinDoctorCheckStatus("FAIL")).toBe("fail");
    expect(classifyDevinDoctorCheckStatus(" warn ")).toBe("warn");
  });

  it("treats unrecognized statuses as unknown", () => {
    expect(classifyDevinDoctorCheckStatus("error")).toBe("unknown");
    expect(classifyDevinDoctorCheckStatus("")).toBe("unknown");
  });
});

describe("summarizeDevinDoctorReport", () => {
  it("partitions failing and warning checks and ignores pass/skip", () => {
    const report: DevinDoctorReport = {
      ok: false,
      checks: [
        { check: "a", status: "pass" },
        { check: "b", status: "skip" },
        { check: "c", status: "warn" },
        { check: "d", status: "fail" },
        { check: "e", status: "future-status" },
      ],
    };
    const summary = summarizeDevinDoctorReport(report);
    expect(summary.failing.map((check) => check.check)).toEqual(["d"]);
    // Unknown future statuses land in the warning bucket: not a pass, but not
    // a failure the CLI named either.
    expect(summary.warning.map((check) => check.check)).toEqual(["c", "e"]);
  });
});

describe("formatDevinDoctorCheckList", () => {
  it("renders the check name, code and detail", () => {
    expect(
      formatDevinDoctorCheckList([
        { check: "otel export", status: "fail", code: "CFG001", detail: "endpoint unreachable" },
      ]),
    ).toBe("otel export (CFG001): endpoint unreachable");
  });

  it("omits the detail when absent", () => {
    expect(formatDevinDoctorCheckList([{ check: "otel export", status: "fail" }])).toBe(
      "otel export",
    );
  });

  it("collapses checks beyond the third into a count", () => {
    const checks = ["a", "b", "c", "d", "e"].map((check) => ({ check, status: "fail" }));
    expect(formatDevinDoctorCheckList(checks)).toBe("a; b; c; and 2 more");
  });

  it("truncates oversized details", () => {
    const detail = "x".repeat(300);
    const rendered = formatDevinDoctorCheckList([{ check: "c", status: "fail", detail }]);
    expect(rendered.length).toBeLessThan(200);
    expect(rendered.endsWith("…")).toBe(true);
  });
});

describe("devinDoctorHealthImpact", () => {
  it("reports no impact for the real healthy report", () => {
    const report = parseDevinDoctorJson(REAL_HEALTHY_OUTPUT);
    expect(report).toBeDefined();
    expect(devinDoctorHealthImpact(report!)).toEqual({ kind: "none" });
  });

  it("reports no impact when every check passes or skips", () => {
    expect(
      devinDoctorHealthImpact({
        ok: true,
        checks: [
          { check: "a", status: "pass" },
          { check: "b", status: "skip" },
        ],
      }),
    ).toEqual({ kind: "none" });
  });

  it("maps the real warning report to a notice naming the check and code", () => {
    const report = parseDevinDoctorJson(REAL_WARNING_OUTPUT);
    expect(report).toBeDefined();
    const impact = devinDoctorHealthImpact(report!);
    expect(impact.kind).toBe("notice");
    if (impact.kind === "notice") {
      expect(impact.message).toContain("a warning");
      expect(impact.message).toContain("env OTEL_EXPORTER_OTLP_TRACES_ENDPOINT (CFG006)");
      expect(impact.message).toContain("not supported by OTLP export; ignored");
    }
  });

  it("pluralizes multiple warnings", () => {
    const impact = devinDoctorHealthImpact({
      ok: true,
      checks: [
        { check: "a", status: "warn", detail: "one" },
        { check: "b", status: "warn", detail: "two" },
      ],
    });
    expect(impact.kind).toBe("notice");
    if (impact.kind === "notice") {
      expect(impact.message).toContain("2 warnings");
    }
  });

  it("maps a failing check to a degraded impact", () => {
    const impact = devinDoctorHealthImpact({
      ok: false,
      checks: [
        { check: "otel export", status: "fail", detail: "endpoint unreachable" },
        { check: "other", status: "pass" },
      ],
    });
    expect(impact.kind).toBe("degraded");
    if (impact.kind === "degraded") {
      expect(impact.message).toContain("a failing environment check");
      expect(impact.message).toContain("otel export: endpoint unreachable");
    }
  });

  it("pluralizes multiple failing checks", () => {
    const impact = devinDoctorHealthImpact({
      ok: false,
      checks: [
        { check: "a", status: "fail" },
        { check: "b", status: "fail" },
      ],
    });
    expect(
      impact.kind === "degraded" && impact.message.includes("2 failing environment checks"),
    ).toBe(true);
  });

  it("prefers failing checks over warnings when both exist", () => {
    const impact = devinDoctorHealthImpact({
      ok: false,
      checks: [
        { check: "a", status: "warn" },
        { check: "b", status: "fail" },
      ],
    });
    expect(impact.kind).toBe("degraded");
  });

  it("trusts the CLI rollup when no check explains a negative ok", () => {
    const impact = devinDoctorHealthImpact({ ok: false, checks: [] });
    expect(impact.kind).toBe("degraded");
    if (impact.kind === "degraded") {
      expect(impact.message).toContain("devin doctor");
    }
  });

  it("does not degrade an all-passing report whose rollup is positive", () => {
    expect(devinDoctorHealthImpact({ ok: true, checks: [] })).toEqual({ kind: "none" });
  });
});
