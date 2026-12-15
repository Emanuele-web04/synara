import { Schema } from "effect";

import { Es256PublicKeyJwk } from "./hostAuth";
import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas";

/**
 * 16 KB is two orders of magnitude over a sealed blob and bounds rows for a caller the service cannot audit,
 * since it cannot read what it stores.
 */
export const HOST_SECRET_CIPHERTEXT_MAX_LENGTH = 16 * 1024;

/** A 12-byte AES-GCM IV is exactly 16 base64url characters; any other width did not come from sealHostSecret and no client could open it. */
export const HOST_SECRET_IV_LENGTH = 16;

/** Five versions recover a bad write, which is noticed within a session or not at all, and bound a host's history. */
export const HOST_SECRET_HISTORY_LIMIT = 5;

/** AES-KW over a 32-byte key is 40 bytes (~56 base64url chars); the bound leaves room for a future wrapping primitive. */
export const SYNC_KEY_WRAP_MAX_LENGTH = 1024;

const Base64Url = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/));

const Ciphertext = Base64Url.check(Schema.isMaxLength(HOST_SECRET_CIPHERTEXT_MAX_LENGTH));
const Iv = Base64Url.check(Schema.isLengthBetween(HOST_SECRET_IV_LENGTH, HOST_SECRET_IV_LENGTH));

/** version is bound into the ciphertext's AEAD data, so a blob moved to another host, owner or version fails to open. */
export const HostSecretEnvelope = Schema.Struct({
  ciphertext: Ciphertext,
  iv: Iv,
  version: PositiveInt,
});
export type HostSecretEnvelope = typeof HostSecretEnvelope.Type;

export const StoredHostSecret = Schema.Struct({
  ...HostSecretEnvelope.fields,
  updatedAt: IsoDateTime,
});
export type StoredHostSecret = typeof StoredHostSecret.Type;

/** A distinct shape, not a 404: no secrets is the ordinary state of a new host and must differ from no such host. */
export const GetHostSecretResponse = Schema.Struct({
  secret: Schema.NullOr(StoredHostSecret),
});
export type GetHostSecretResponse = typeof GetHostSecretResponse.Type;

/** envelope.version must be expectedVersion + 1: the client seals under the new version, so a mismatch leaves an unopenable ciphertext. */
export const PutHostSecretRequest = Schema.Struct({
  expectedVersion: NonNegativeInt,
  envelope: HostSecretEnvelope,
});
export type PutHostSecretRequest = typeof PutHostSecretRequest.Type;

export const PutHostSecretResponse = Schema.Struct({
  secret: StoredHostSecret,
});
export type PutHostSecretResponse = typeof PutHostSecretResponse.Type;

/** The current version is disclosed on purpose: the caller proved ownership and would otherwise re-read blindly. */
export const HostSecretConflictBody = Schema.Struct({
  error: Schema.Literal("host_secret_version_conflict"),
  message: TrimmedNonEmptyString,
  currentVersion: NonNegativeInt,
});
export type HostSecretConflictBody = typeof HostSecretConflictBody.Type;

/**
 * The pairing hand-off blob, mirroring `WrappedSyncKey` in
 * `@synara/shared/hostSecrets` field for field. The service relays it and
 * cannot open it: the Sync Key is wrapped under a key derived from an ECDH
 * shared secret whose private halves never leave the two devices.
 */
export const SyncKeyWrap = Schema.Struct({
  ephemeralPublicJwk: Es256PublicKeyJwk,
  recipientPublicJwk: Es256PublicKeyJwk,
  wrapped: Base64Url.check(Schema.isMaxLength(SYNC_KEY_WRAP_MAX_LENGTH)),
});
export type SyncKeyWrap = typeof SyncKeyWrap.Type;

/** Cross-user delivery is impossible: recipientDeviceId resolves inside the caller's device set, and an unknown device is a 404. */
export const PutSyncKeyWrapRequest = Schema.Struct({
  recipientDeviceId: Schema.String.check(Schema.isUUID(undefined)),
  wrap: SyncKeyWrap,
});
export type PutSyncKeyWrapRequest = typeof PutSyncKeyWrapRequest.Type;

export const PutSyncKeyWrapResponse = Schema.Struct({
  recipientDeviceId: Schema.String.check(Schema.isUUID(undefined)),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type PutSyncKeyWrapResponse = typeof PutSyncKeyWrapResponse.Type;

/** Single delivery: the row is deleted in the same statement as the fetch, so a wrap cannot be replayed and a second fetch is a 404. */
export const GetSyncKeyWrapResponse = Schema.Struct({
  wrap: SyncKeyWrap,
  createdAt: IsoDateTime,
});
export type GetSyncKeyWrapResponse = typeof GetSyncKeyWrapResponse.Type;

export const SyncKeyPairingRequest = Schema.Struct({
  recipientDeviceId: Schema.String.check(Schema.isUUID(undefined)),
  recipientPublicJwk: Es256PublicKeyJwk,
});
export type SyncKeyPairingRequest = typeof SyncKeyPairingRequest.Type;

export const SyncKeyPairingVerificationCode = Schema.String.check(
  Schema.isPattern(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/),
);

export const SyncKeyPairingCode = Schema.Struct({
  verificationCode: SyncKeyPairingVerificationCode,
});
export type SyncKeyPairingCode = typeof SyncKeyPairingCode.Type;

export const ConfirmSyncKeyPairingRequest = SyncKeyPairingCode;
export type ConfirmSyncKeyPairingRequest = typeof ConfirmSyncKeyPairingRequest.Type;
