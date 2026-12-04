// FILE: devinFusionPairing.ts
// Purpose: Structurally parses Devin Fusion pairing model values and selects the canonical
//          model value for a lead+sidekick while thought level and speed stay independent axes.
// Layer: Shared provider-model helpers
// Exports: Devin pairing parsing, canonical lookup, selection resolution, and config-axis constants.

import type { DevinModelOptions, ProviderModelDescriptor } from "@synara/contracts";

import { humanizeModelSlug, trimOrNull } from "./model.ts";

export type DevinPairingSpeed = "standard" | "fast" | "ultrafast";

const PAIRING_SEPARATOR = "-sidekick-";
const PAIRING_SPEED_SUFFIXES: ReadonlyArray<{
  suffix: string;
  speed: DevinPairingSpeed;
}> = [
  { suffix: "-ultrafast", speed: "ultrafast" },
  { suffix: "-lightning", speed: "ultrafast" },
  { suffix: "-priority", speed: "fast" },
  { suffix: "-fast", speed: "fast" },
];

const PAIRING_EFFORT_ORDER = [
  "",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "adaptive",
  "thinking",
] as const;
const KNOWN_PAIRING_EFFORTS: ReadonlySet<string> = new Set(PAIRING_EFFORT_ORDER);
const PAIRING_EFFORT_LABELS: Readonly<Record<string, string>> = {
  "": "Default",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  adaptive: "Adaptive",
  thinking: "Thinking",
};
const PAIRING_SPEED_LABELS: Readonly<Record<DevinPairingSpeed, string>> = {
  standard: "Standard",
  fast: "Fast",
  ultrafast: "Ultrafast",
};

/** ACP config values Devin currently advertises for its independent thought-level axis. */
export const DEVIN_THOUGHT_LEVEL_VALUES = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
/** ACP config values Devin currently advertises for its independent speed axis. */
export const DEVIN_SPEED_VALUES = ["standard", "ultrafast"] as const;

export interface DevinPairingParts {
  readonly lead: string;
  readonly effort: string;
  readonly speed: DevinPairingSpeed;
  readonly sidekick: string;
}

export interface DevinPairingVariant {
  readonly uid: string;
  readonly label: string;
  readonly parts: DevinPairingParts;
  /** Canonical values are the standard-speed representative Devin ACP exposes in `model`. */
  readonly canonical: boolean;
}

export interface DevinPairingModel {
  readonly slug: string;
  readonly variants: ReadonlyArray<DevinPairingVariant>;
  /** Standard-speed first occurrence for each lead+sidekick; these are the ACP model values. */
  readonly canonicalVariants: ReadonlyArray<DevinPairingVariant>;
  readonly leads: ReadonlyArray<{ value: string; label: string }>;
  readonly sidekicks: ReadonlyArray<{ value: string; label: string }>;
}

export interface DevinPairingSelection {
  readonly parts: DevinPairingParts;
  readonly explicit: boolean;
  /** Canonical ACP model value selected or used as compose baseline. */
  readonly model: string | undefined;
  /** The raw pin parsed as a legacy matrix variant rather than an ACP canonical value. */
  readonly legacyUid: string | undefined;
}

function humanizeToken(token: string): string {
  return PAIRING_EFFORT_LABELS[token] ?? humanizeModelSlug(token);
}

function unwrapPairingLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  if (!trimmed) return undefined;
  const open = trimmed.indexOf("(");
  const close = trimmed.lastIndexOf(")");
  return open >= 0 && close > open ? trimmed.slice(open + 1, close).trim() : trimmed;
}

function stripFamilyPrefix(uid: string, familySlug: string): string | null {
  const directPrefix = `${familySlug}-`;
  if (uid.startsWith(directPrefix)) return uid.slice(directPrefix.length);
  const hyphenatedPrefix = `${familySlug.replaceAll(".", "-")}-`;
  if (hyphenatedPrefix !== directPrefix && uid.startsWith(hyphenatedPrefix)) {
    return uid.slice(hyphenatedPrefix.length);
  }
  return null;
}

function stripTrailingSpeed(leadPart: string): { core: string; speed: DevinPairingSpeed } {
  for (const entry of PAIRING_SPEED_SUFFIXES) {
    if (leadPart.endsWith(entry.suffix) && leadPart.length > entry.suffix.length) {
      return { core: leadPart.slice(0, -entry.suffix.length), speed: entry.speed };
    }
  }
  return { core: leadPart, speed: "standard" };
}

interface RawPairingEntry {
  readonly uid: string;
  readonly rawLabel: string | undefined;
  readonly leadCore: string;
  readonly speed: DevinPairingSpeed;
  readonly sidekick: string;
}

function extractRawPairingEntry(
  familySlug: string,
  variant: { model?: string | undefined; label?: string | undefined },
): RawPairingEntry | null {
  const uid = variant.model?.trim();
  if (!uid) return null;
  const rest = stripFamilyPrefix(uid, familySlug);
  if (!rest) return null;
  const separatorIndex = rest.indexOf(PAIRING_SEPARATOR);
  if (separatorIndex <= 0) return null;
  const leadPart = rest.slice(0, separatorIndex).trim();
  const sidekick = rest.slice(separatorIndex + PAIRING_SEPARATOR.length).trim();
  if (!leadPart || !sidekick) return null;
  const { core, speed } = stripTrailingSpeed(leadPart);
  if (!core) return null;
  return { uid, rawLabel: unwrapPairingLabel(variant.label), leadCore: core, speed, sidekick };
}

function splitKnownEffort(leadCore: string): { lead: string; effort: string } | null {
  const dashIndex = leadCore.lastIndexOf("-");
  if (dashIndex <= 0) return null;
  const candidateEffort = leadCore.slice(dashIndex + 1);
  return KNOWN_PAIRING_EFFORTS.has(candidateEffort)
    ? { lead: leadCore.slice(0, dashIndex), effort: candidateEffort }
    : null;
}

function leadLabelFromProviderLabel(
  rawLabel: string | undefined,
  parts: DevinPairingParts,
): string | null {
  if (!rawLabel) return null;
  const plusIndex = rawLabel.lastIndexOf(" + ");
  if (plusIndex <= 0) return null;
  let text = rawLabel.slice(0, plusIndex).trim();
  if (parts.speed === "ultrafast") text = text.replace(/\s+(?:Ultrafast|Lightning)$/iu, "").trim();
  else if (parts.speed === "fast") text = text.replace(/\s+(?:Fast|Priority)$/iu, "").trim();
  if (parts.effort && parts.effort !== "thinking") text = text.replace(/\s+Thinking$/iu, "").trim();
  if (parts.effort) {
    const labels = Array.from(
      new Set(
        [
          PAIRING_EFFORT_LABELS[parts.effort],
          parts.effort === "none" ? "No Thinking" : undefined,
          parts.effort === "xhigh" ? "XHigh" : undefined,
          humanizeModelSlug(parts.effort),
          parts.effort,
        ].filter((value): value is string => Boolean(value)),
      ),
    );
    for (const candidate of labels) {
      const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const stripped = text.replace(new RegExp(`\\s+${escaped}$`, "iu"), "").trim();
      if (stripped !== text && stripped.length > 0) {
        text = stripped;
        break;
      }
    }
  }
  return text.length > 0 ? text : null;
}

function sidekickLabel(variant: DevinPairingVariant): string {
  const plusIndex = variant.label.lastIndexOf(" + ");
  return plusIndex >= 0 ? variant.label.slice(plusIndex + 3).trim() : variant.label;
}

function fallbackVariantLabel(parts: DevinPairingParts): string {
  const leadParts = [humanizeModelSlug(parts.lead)];
  if (parts.effort) leadParts.push(humanizeToken(parts.effort));
  if (parts.speed !== "standard") leadParts.push(PAIRING_SPEED_LABELS[parts.speed]);
  return `${leadParts.join(" ")} + ${humanizeModelSlug(parts.sidekick)}`;
}

/** Structural detector for Devin families whose concrete values use `…-sidekick-…`. */
export function getDevinPairingModel(
  runtimeModel: ProviderModelDescriptor | null | undefined,
): DevinPairingModel | null {
  const slug = runtimeModel?.slug?.trim();
  const rawVariants = runtimeModel?.modelVariants;
  if (!slug || !rawVariants?.length) return null;
  const rawEntries = rawVariants
    .map((variant) => extractRawPairingEntry(slug, variant))
    .filter((entry): entry is RawPairingEntry => entry !== null);
  if (rawEntries.length === 0) return null;

  const pass1 = rawEntries.map((entry) => ({ entry, known: splitKnownEffort(entry.leadCore) }));
  const knownLeads = Array.from(
    new Set(pass1.flatMap((item) => (item.known ? [item.known.lead] : []))),
  ).toSorted((left, right) => right.length - left.length);

  const variants: DevinPairingVariant[] = [];
  const leads = new Map<string, string>();
  const sidekicks = new Map<string, string>();
  const canonicalKeys = new Set<string>();
  const canonicalVariants: DevinPairingVariant[] = [];

  for (const { entry, known } of pass1) {
    let lead: string;
    let effort: string;
    if (known) {
      lead = known.lead;
      effort = known.effort;
    } else {
      const matchedLead = knownLeads.find((candidate) =>
        entry.leadCore.startsWith(`${candidate}-`),
      );
      if (matchedLead) {
        lead = matchedLead;
        effort = entry.leadCore.slice(matchedLead.length + 1);
      } else {
        lead = entry.leadCore;
        effort = "";
      }
    }
    const parts = { lead, effort, speed: entry.speed, sidekick: entry.sidekick };
    const variant: DevinPairingVariant = {
      uid: entry.uid,
      label: entry.rawLabel ?? fallbackVariantLabel(parts),
      parts,
      canonical: false,
    };
    if (entry.speed === "standard") {
      const key = `${lead}\0${entry.sidekick}`;
      if (!canonicalKeys.has(key)) {
        canonicalKeys.add(key);
        const canonicalVariant = { ...variant, canonical: true };
        canonicalVariants.push(canonicalVariant);
        variants.push(canonicalVariant);
      } else {
        variants.push(variant);
      }
    } else {
      variants.push(variant);
    }
    if (!leads.has(lead)) {
      leads.set(lead, leadLabelFromProviderLabel(entry.rawLabel, parts) ?? humanizeModelSlug(lead));
    }
    if (!sidekicks.has(entry.sidekick)) sidekicks.set(entry.sidekick, sidekickLabel(variant));
  }

  return {
    slug,
    variants,
    canonicalVariants,
    leads: [...leads].map(([value, label]) => ({ value, label })),
    sidekicks: [...sidekicks].map(([value, label]) => ({ value, label })),
  };
}

export function devinPairingLeadLabel(pairing: DevinPairingModel, lead: string): string {
  return pairing.leads.find((option) => option.value === lead)?.label ?? humanizeModelSlug(lead);
}

export function devinPairingSidekickLabel(pairing: DevinPairingModel, sidekick: string): string {
  return (
    pairing.sidekicks.find((option) => option.value === sidekick)?.label ??
    humanizeModelSlug(sidekick)
  );
}

/** Compact display name without the legacy embedded lead effort/speed. */
export function devinPairingDisplayLabel(
  pairing: DevinPairingModel,
  parts: Pick<DevinPairingParts, "lead" | "sidekick">,
): string {
  return `${devinPairingLeadLabel(pairing, parts.lead)} + ${devinPairingSidekickLabel(pairing, parts.sidekick)}`;
}

export function devinPairingSidekicksForLead(
  pairing: DevinPairingModel,
  lead: string,
): ReadonlyArray<{ value: string; label: string }> {
  const forLead = new Set(
    pairing.canonicalVariants
      .filter((variant) => variant.parts.lead === lead)
      .map((variant) => variant.parts.sidekick),
  );
  const filtered = pairing.sidekicks.filter((option) => forLead.has(option.value));
  return filtered.length > 0 ? filtered : pairing.sidekicks;
}

/** Canonical ACP value for lead+sidekick; falls back within the canonical advertised list. */
export function resolveDevinPairingModelValue(
  pairing: DevinPairingModel,
  desired: { lead?: string | undefined; sidekick?: string | undefined },
): string | undefined {
  const candidates = [
    { lead: desired.lead, sidekick: desired.sidekick },
    { lead: desired.lead, sidekick: undefined },
    { lead: undefined, sidekick: undefined },
  ];
  for (const candidate of candidates) {
    const match = pairing.canonicalVariants.find(
      (variant) =>
        (candidate.lead === undefined || variant.parts.lead === candidate.lead) &&
        (candidate.sidekick === undefined || variant.parts.sidekick === candidate.sidekick),
    );
    if (match) return match.uid;
  }
  return undefined;
}

function canonicalForParts(
  pairing: DevinPairingModel,
  parts: DevinPairingParts,
): DevinPairingVariant | undefined {
  return pairing.canonicalVariants.find(
    (variant) => variant.parts.lead === parts.lead && variant.parts.sidekick === parts.sidekick,
  );
}

/** Resolves an exact canonical pin and migrates legacy matrix pins onto their canonical pairing. */
export function currentDevinPairing(
  pairing: DevinPairingModel,
  modelOptions: Pick<DevinModelOptions, "modelVariant"> | null | undefined,
): DevinPairingSelection {
  const uid = trimOrNull(modelOptions?.modelVariant);
  const raw = uid ? pairing.variants.find((variant) => variant.uid === uid) : undefined;
  const canonical =
    raw?.canonical === true ? raw : raw ? canonicalForParts(pairing, raw.parts) : undefined;
  const baseline = canonical ?? raw ?? pairing.canonicalVariants[0];
  return baseline
    ? {
        parts: baseline.parts,
        explicit: canonical !== undefined,
        model: canonical?.uid ?? resolveDevinPairingModelValue(pairing, baseline.parts),
        legacyUid: raw && raw.canonical !== true ? raw.uid : undefined,
      }
    : {
        parts: { lead: "", effort: "", speed: "standard", sidekick: "" },
        explicit: false,
        model: undefined,
        legacyUid: undefined,
      };
}

/** Canonicalize a persisted legacy pairing pin before it is sent as Devin's `model` config value. */
export function resolveCanonicalDevinPairingVariant(
  runtimeModel: ProviderModelDescriptor | null | undefined,
  modelVariant: string | null | undefined,
): string | undefined {
  const pairing = getDevinPairingModel(runtimeModel);
  const uid = trimOrNull(modelVariant);
  if (!pairing || !uid) return undefined;
  const raw = pairing.variants.find((variant) => variant.uid === uid);
  if (!raw) return undefined;
  return raw.canonical ? raw.uid : canonicalForParts(pairing, raw.parts)?.uid;
}

/** Legacy matrix aliases map onto Devin's current independent `speed` axis. */
export function devinPairingLegacySpeed(parts: DevinPairingParts): "standard" | "ultrafast" {
  return parts.speed === "standard" ? "standard" : "ultrafast";
}

export function isDevinThoughtLevel(value: string): boolean {
  return (DEVIN_THOUGHT_LEVEL_VALUES as ReadonlyArray<string>).includes(value);
}

export function isDevinSpeed(value: string): boolean {
  return (DEVIN_SPEED_VALUES as ReadonlyArray<string>).includes(value);
}
