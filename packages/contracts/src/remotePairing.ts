import { Schema } from "effect";
import { boundedTrimmedNonEmptyString, EnvironmentId, IsoDateTime } from "./baseSchemas";
import { DevicePublicKeyJwk } from "./hostAuth";

export const RemoteTrustScope = Schema.Struct({
  environmentId: EnvironmentId,
  rootFingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  accountAuthority: boundedTrimmedNonEmptyString(2048),
  userId: boundedTrimmedNonEmptyString(256),
  organizationId: boundedTrimmedNonEmptyString(256),
});
export type RemoteTrustScope = typeof RemoteTrustScope.Type;

export const RemotePairingBundle = Schema.Struct({
  v: Schema.Literal(2),
  ...RemoteTrustScope.fields,
  channel: Schema.Literals(["stable", "beta", "canary", "dev"]),
  rootCertificate: boundedTrimmedNonEmptyString(8192),
  hostId: boundedTrimmedNonEmptyString(256),
  label: boundedTrimmedNonEmptyString(128),
  inviteId: Schema.String.check(Schema.isUUID(4)),
  secret: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  expiresAt: IsoDateTime,
});
export type RemotePairingBundle = typeof RemotePairingBundle.Type;

export const RemotePairingDevice = Schema.Struct({
  deviceJkt: boundedTrimmedNonEmptyString(128),
  publicKey: DevicePublicKeyJwk,
  label: boundedTrimmedNonEmptyString(128),
});
export type RemotePairingDevice = typeof RemotePairingDevice.Type;

export const RemotePairingStatus = Schema.Struct({
  inviteId: Schema.String,
  expiresAt: IsoDateTime,
  pendingDevice: Schema.NullOr(RemotePairingDevice),
  approved: Schema.Boolean,
  revoked: Schema.Boolean,
});
export type RemotePairingStatus = typeof RemotePairingStatus.Type;

/**
 * How a device gained access: an explicit owner approval, a scanned owner QR
 * with the owner's account grant, or automatic enrolment of the owner's own
 * signed-in device. Optional so older hosts still decode.
 */
export const RemoteDeviceEnrollment = Schema.Literals(["approval", "qr", "account"]);
export type RemoteDeviceEnrollment = typeof RemoteDeviceEnrollment.Type;

export const RemoteTrustedDevice = Schema.Struct({
  ...RemotePairingDevice.fields,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  approvedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
  enrolledVia: Schema.optional(RemoteDeviceEnrollment),
  lastConnectedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type RemoteTrustedDevice = typeof RemoteTrustedDevice.Type;

export const SshHostAlias = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
);

/** A config alias, hostname or explicit OpenSSH user@host destination (no options or URI). */
export const SshHostTarget = Schema.Union([
  SshHostAlias,
  Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}@[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
  ),
]);

/** An OpenSSH alias with the destination `ssh -G` resolves for it. */
export const SshHostEntry = Schema.Struct({
  alias: SshHostAlias,
  user: Schema.optional(boundedTrimmedNonEmptyString(256)),
  hostname: Schema.optional(boundedTrimmedNonEmptyString(256)),
  proxyJump: Schema.optional(boundedTrimmedNonEmptyString(256)),
});
export type SshHostEntry = typeof SshHostEntry.Type;

/** Why an SSH host is not ready for setup. Each reason maps to one fix the user can apply. */
export const SshProbeProblem = Schema.Literals([
  "host-key-unknown",
  "host-key-changed",
  "auth",
  "unreachable",
  "unsupported-os",
  "unsupported-arch",
  "unsupported-libc",
  "missing-tools",
]);
export type SshProbeProblem = typeof SshProbeProblem.Type;

export const RemoteAccessRequest = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("add-ssh-host"), alias: SshHostTarget }),
  Schema.Struct({ operation: Schema.Literal("probe-ssh-host"), alias: SshHostTarget }),
  /** Download (once) and copy this desktop's runtime to the host. Long-running; cancellable. */
  Schema.Struct({ operation: Schema.Literal("copy-ssh-runtime"), alias: SshHostTarget }),
  Schema.Struct({ operation: Schema.Literal("ssh-runtime-progress"), alias: SshHostTarget }),
  Schema.Struct({ operation: Schema.Literal("ssh-host-versions") }),
  /** Stop an SSH host's server and start this desktop's runtime version on it. */
  Schema.Struct({
    operation: Schema.Literal("restart-ssh-host"),
    hostId: Schema.String,
    environmentId: EnvironmentId,
  }),
  Schema.Struct({
    operation: Schema.Literal("list-ssh-aliases"),
    /** Resolve only configured aliases in this list of saved targets. */
    only: Schema.optional(Schema.Array(SshHostTarget)),
  }),
  Schema.Struct({
    operation: Schema.Literal("revoke-account-sessions"),
    deviceId: Schema.String.check(Schema.isUUID(undefined)),
  }),
  Schema.Struct({ operation: Schema.Literal("device-info") }),
  Schema.Struct({
    operation: Schema.Literal("re-register-device"),
    recoveryId: Schema.String.check(Schema.isUUID(4)),
  }),
  Schema.Struct({ operation: Schema.Literal("reset-identity"), environmentId: EnvironmentId }),
  Schema.Struct({ operation: Schema.Literal("create-invitation") }),
  Schema.Struct({ operation: Schema.Literal("create-code") }),
  Schema.Struct({
    operation: Schema.Literal("redeem-code"),
    code: boundedTrimmedNonEmptyString(32),
  }),
  Schema.Struct({
    operation: Schema.Literal("confirm-code"),
    inviteId: Schema.String,
    rootFingerprint: Schema.String,
  }),
  Schema.Struct({ operation: Schema.Literal("list") }),
  Schema.Struct({
    operation: Schema.Literal("approve"),
    inviteId: Schema.String,
    deviceJkt: boundedTrimmedNonEmptyString(128),
  }),
  Schema.Struct({ operation: Schema.Literal("cancel-invitation"), inviteId: Schema.String }),
  /** Owner switch: off refuses new and existing remote sessions without forgetting devices. */
  Schema.Struct({ operation: Schema.Literal("set-allow-connections"), enabled: Schema.Boolean }),
  Schema.Struct({
    operation: Schema.Literal("revoke-device"),
    deviceJkt: boundedTrimmedNonEmptyString(128),
  }),
  Schema.Struct({ operation: Schema.Literal("pair"), bundle: RemotePairingBundle }),
  Schema.Struct({ operation: Schema.Literal("forget-host"), environmentId: EnvironmentId }),
]);
export type RemoteAccessRequest = typeof RemoteAccessRequest.Type;
export const RemoteAccessInput = Schema.Struct({ request: RemoteAccessRequest });

export const RemoteAccessResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ssh-aliases"), hosts: Schema.Array(SshHostEntry) }),
  Schema.Struct({ kind: Schema.Literal("ssh-runtime-ready") }),
  Schema.Struct({
    kind: Schema.Literal("ssh-host-versions"),
    desktopVersion: Schema.String,
    hosts: Schema.Array(
      Schema.Struct({
        hostId: Schema.String,
        running: Schema.optional(Schema.String),
        updateReady: Schema.Boolean,
        updating: Schema.Boolean,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("ssh-runtime-progress"),
    /** Absent when no copy is running for this host. */
    phase: Schema.optional(Schema.Literals(["download", "copy"])),
    doneBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    totalBytes: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.Struct({
    kind: Schema.Literal("ssh-probe"),
    /** Set when the host cannot be set up yet. */
    problem: Schema.optional(SshProbeProblem),
    /** Requirements missing on the host, for `missing-tools`. */
    missing: Schema.optional(Schema.Array(boundedTrimmedNonEmptyString(64))),
    /** `uname -s`, `uname -m` and the os-release name as the host reports them. */
    system: Schema.optional(boundedTrimmedNonEmptyString(64)),
    arch: Schema.optional(boundedTrimmedNonEmptyString(64)),
    osName: Schema.optional(boundedTrimmedNonEmptyString(128)),
    /** `getconf GNU_LIBC_VERSION`, e.g. "glibc 2.36". Absent on musl hosts. */
    libc: Schema.optional(boundedTrimmedNonEmptyString(64)),
    /** Whether this desktop's runtime version is already copied to the SSH user's home. */
    installed: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("pairing-code"),
    code: Schema.String,
    inviteId: Schema.String,
    expiresAt: IsoDateTime,
    rootFingerprint: Schema.String,
    /** The host's account API issuer, for the scannable link. Absent from older hosts. */
    accountAuthority: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("pairing-preview"),
    inviteId: Schema.String,
    environmentId: EnvironmentId,
    label: Schema.String,
    rootFingerprint: Schema.String,
    expiresAt: IsoDateTime,
    /** Key that actually redeemed the code, even if another window changed device identity. */
    deviceJkt: Schema.optional(boundedTrimmedNonEmptyString(128)),
  }),
  Schema.Struct({
    kind: Schema.Literal("account-sessions-revoked"),
    confirmed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    pending: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    kind: Schema.Literal("device-info"),
    deviceJkt: boundedTrimmedNonEmptyString(128),
    label: boundedTrimmedNonEmptyString(128),
  }),
  Schema.Struct({
    kind: Schema.Literal("device-registration-revoked"),
    recoveryId: Schema.String.check(Schema.isUUID(4)),
  }),
  Schema.Struct({ kind: Schema.Literal("invitation"), bundle: RemotePairingBundle }),
  Schema.Struct({
    kind: Schema.Literal("host-state"),
    invitations: Schema.Array(RemotePairingStatus),
    devices: Schema.Array(RemoteTrustedDevice),
    rootFingerprint: Schema.optional(Schema.String),
    rootExpiresAt: Schema.NullOr(IsoDateTime),
    rootNeedsRepair: Schema.Boolean,
    /** Absent on hosts that predate the owner switch. */
    allowConnections: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("paired"),
    environmentId: EnvironmentId,
    hostId: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("done") }),
]);
export type RemoteAccessResult = typeof RemoteAccessResult.Type;

/** Rendezvous only: the short code is not the host invitation secret. */
export const RemotePairingCode = Schema.String.check(
  Schema.isPattern(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
);
export const RemotePairingCodeResult = Schema.Struct({
  code: RemotePairingCode,
  inviteId: Schema.String,
  expiresAt: IsoDateTime,
});
export const RedeemRemotePairingCode = Schema.Struct({
  code: RemotePairingCode,
  deviceJkt: boundedTrimmedNonEmptyString(128),
  proof: boundedTrimmedNonEmptyString(4096),
});
