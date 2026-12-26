// FILE: DevinDoctor.ts
// Purpose: Pure interpretation of `devin doctor --json` output.
// Layer: Provider ACP helper
// Exports: parseDevinDoctorJson, devinDoctorHealthImpact, formatDevinDoctorCheckList,
//   DEVIN_DOCTOR_ARGS and the report/impact contracts.
//
// The doctor output is untrusted child-process output, so parsing validates the
// shape field by field and drops malformed check entries instead of trusting
// types. No process spawning lives here; the health check in ProviderHealth
// owns running the CLI and deciding when the probe applies.

import { redactAcpLogSecrets } from "./AcpNativeLogging.ts";

/** `in-process` keeps the probe read-only: no background daemon is started as a side effect. */
export const DEVIN_DOCTOR_ARGS = ["doctor", "--json", "--process-model", "in-process"] as const;

/**
 * The CLI currently emits `pass`, `warn`, `fail` and `skip`. Unknown future
 * statuses are preserved verbatim and treated as warnings: they are not a
 * pass, so they deserve attention without claiming a hard failure.
 */
export type DevinDoctorCheckStatus = "pass" | "warn" | "fail" | "skip";

export interface DevinDoctorCheck {
  readonly check: string;
  readonly status: string;
  readonly detail?: string;
  readonly code?: string;
}

export interface DevinDoctorReport {
  readonly ok: boolean;
  readonly checks: ReadonlyArray<DevinDoctorCheck>;
}

const DEVIN_DOCTOR_MAX_PARSE_BYTES = 1024 * 1024;
const DEVIN_DOCTOR_DETAIL_MAX_CHARS = 160;
const DEVIN_DOCTOR_ENUMERATED_CHECKS_MAX = 3;

function redactDevinDoctorField(value: unknown): string {
  return typeof value === "string" ? String(redactAcpLogSecrets(value)).trim() : "";
}

function parseDevinDoctorCheck(value: unknown): DevinDoctorCheck | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  // Doctor output is untrusted child-process text: redact secrets before the
  // fields can reach ServerProviderStatus.message, and drop fields that
  // redact to nothing.
  const check = redactDevinDoctorField(record.check);
  const status = typeof record.status === "string" ? record.status.trim() : "";
  if (!check || !status) return undefined;
  const detail = redactDevinDoctorField(record.detail);
  const code = redactDevinDoctorField(record.code);
  return {
    check,
    status,
    ...(detail ? { detail } : {}),
    ...(code ? { code } : {}),
  };
}

/**
 * Parse the stdout of `devin doctor --json`. Returns undefined when the output
 * is not JSON or fails the top-level shape check (`ok` boolean, `checks`
 * array); malformed entries inside `checks` are dropped individually so one
 * bad row cannot hide the rest of the report.
 */
export function parseDevinDoctorJson(stdout: string): DevinDoctorReport | undefined {
  const trimmed = stdout.trim();
  if (!trimmed || trimmed.length > DEVIN_DOCTOR_MAX_PARSE_BYTES || !trimmed.startsWith("{")) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (typeof record.ok !== "boolean" || !Array.isArray(record.checks)) return undefined;
  const checks = record.checks.flatMap((entry) => {
    const check = parseDevinDoctorCheck(entry);
    return check ? [check] : [];
  });
  return { ok: record.ok, checks };
}

export function classifyDevinDoctorCheckStatus(status: string): DevinDoctorCheckStatus | "unknown" {
  switch (status.trim().toLowerCase()) {
    case "pass":
      return "pass";
    case "warn":
      return "warn";
    case "fail":
      return "fail";
    case "skip":
      return "skip";
    default:
      return "unknown";
  }
}

export interface DevinDoctorReportSummary {
  readonly failing: ReadonlyArray<DevinDoctorCheck>;
  // `warn` entries plus any unrecognized status: not a pass, so worth surfacing,
  // but not evidence the CLI itself calls a failure.
  readonly warning: ReadonlyArray<DevinDoctorCheck>;
}

export function summarizeDevinDoctorReport(report: DevinDoctorReport): DevinDoctorReportSummary {
  const failing: DevinDoctorCheck[] = [];
  const warning: DevinDoctorCheck[] = [];
  for (const check of report.checks) {
    const status = classifyDevinDoctorCheckStatus(check.status);
    if (status === "fail") failing.push(check);
    else if (status === "warn" || status === "unknown") warning.push(check);
  }
  return { failing, warning };
}

function truncateDevinDoctorDetail(detail: string): string {
  if (detail.length <= DEVIN_DOCTOR_DETAIL_MAX_CHARS) return detail;
  return `${detail.slice(0, DEVIN_DOCTOR_DETAIL_MAX_CHARS - 1)}…`;
}

function formatDevinDoctorCheck(check: DevinDoctorCheck): string {
  const label = check.code ? `${check.check} (${check.code})` : check.check;
  return check.detail ? `${label}: ${truncateDevinDoctorDetail(check.detail)}` : label;
}

/** Render at most three checks inline, then collapse the rest into a count. */
export function formatDevinDoctorCheckList(checks: ReadonlyArray<DevinDoctorCheck>): string {
  const enumerated = checks.slice(0, DEVIN_DOCTOR_ENUMERATED_CHECKS_MAX);
  const rendered = enumerated.map(formatDevinDoctorCheck).join("; ");
  const remainder = checks.length - enumerated.length;
  return remainder > 0 ? `${rendered}; and ${remainder} more` : rendered;
}

export type DevinDoctorHealthImpact =
  | { readonly kind: "none" }
  // Warnings only: the provider stays ready, but the notice belongs on its
  // settings row so a misconfigured environment is not invisible.
  | { readonly kind: "notice"; readonly message: string }
  // At least one failing check: the CLI's own diagnostic says the environment
  // is broken, which maps to the provider warning state (degraded, still usable).
  | { readonly kind: "degraded"; readonly message: string };

/**
 * Map a doctor report onto provider health. Passing and skipped checks carry
 * no signal; warnings produce a ready-state notice; failures degrade the
 * provider to a warning state. When no check explains it but the CLI's own
 * `ok` rollup is false, the rollup still wins over silence: the report cannot
 * name the problem, so the message points at `devin doctor` for the detail.
 */
export function devinDoctorHealthImpact(report: DevinDoctorReport): DevinDoctorHealthImpact {
  const { failing, warning } = summarizeDevinDoctorReport(report);
  if (failing.length > 0) {
    const subject =
      failing.length === 1
        ? "a failing environment check"
        : `${failing.length} failing environment checks`;
    return {
      kind: "degraded",
      message: `Devin doctor reports ${subject}: ${formatDevinDoctorCheckList(failing)}.`,
    };
  }
  if (warning.length > 0) {
    const subject = warning.length === 1 ? "a warning" : `${warning.length} warnings`;
    return {
      kind: "notice",
      message: `Devin doctor reports ${subject}: ${formatDevinDoctorCheckList(warning)}.`,
    };
  }
  if (!report.ok) {
    return {
      kind: "degraded",
      message:
        "Devin doctor reports the environment is unhealthy without naming a failing check. Run `devin doctor` for the full report.",
    };
  }
  return { kind: "none" };
}
