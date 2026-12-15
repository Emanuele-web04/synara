import type {
  GetHostSecretResponse,
  GetSyncKeyWrapResponse,
  ListDevicesResponse,
  ListHostsResponse,
  PutHostSecretRequest,
  PutHostSecretResponse,
  PutSyncKeyWrapRequest,
  PutSyncKeyWrapResponse,
  SyncKeyPairingCode,
  SyncKeyPairingRequest,
} from "@synara/contracts";
import {
  generatePairingKeyPair,
  generateSyncKey,
  openHostSecret,
  pairingVerificationCode,
  rotateHostSecrets,
  sealHostSecret,
  unwrapSyncKey,
  wrapSyncKey,
  type HostSecretEntry,
  type PairingKeyPair,
  type WrappedSyncKey,
} from "@synara/shared/hostSecrets";

import {
  readHostSecretsPendingRotation,
  readHostSecretsSyncKey,
  writeHostSecretsPendingRotation,
  writeHostSecretsSyncKey,
  type HostSecretsPendingRotation,
} from "./syncKeyStore";

export interface HostSecretsCoordinatorApi {
  listHosts(): Promise<ListHostsResponse>;
  listDevices(): Promise<ListDevicesResponse>;
  getHostSecret(hostId: string): Promise<GetHostSecretResponse>;
  putHostSecret(hostId: string, request: PutHostSecretRequest): Promise<PutHostSecretResponse>;
  putSyncKeyWrap(request: PutSyncKeyWrapRequest): Promise<PutSyncKeyWrapResponse>;
  takeSyncKeyWrap(deviceId: string): Promise<GetSyncKeyWrapResponse>;
  revokeDevice(deviceId: string): Promise<void>;
}

interface PendingRecipientPairing {
  readonly keys: PairingKeyPair;
  received?: {
    readonly wrapped: WrappedSyncKey;
    readonly verificationCode: string;
    remainingAttempts: number;
  };
}

/** Retries forgive typos; the cap limits guesses at a genuinely wrong code. Enforced here, not in the UI */
const MAX_PAIRING_CONFIRMATION_ATTEMPTS = 3;

export class PairingVerificationError extends Error {
  constructor(
    readonly remainingAttempts: number,
    message: string,
  ) {
    super(message);
    this.name = "PairingVerificationError";
  }
}

export class HostSecretsCoordinator {
  #pendingRecipient: PendingRecipientPairing | undefined;

  constructor(
    readonly options: {
      readonly accountUrl: string;
      readonly userId: string;
      readonly deviceId: string;
      readonly syncKeyFilePath: string;
      readonly persistForAccount: (write: () => Promise<void>) => Promise<void>;
      readonly api: HostSecretsCoordinatorApi;
    },
  ) {}

  async #readSyncKey(): Promise<CryptoKey | undefined> {
    return readHostSecretsSyncKey({
      filePath: this.options.syncKeyFilePath,
      accountUrl: this.options.accountUrl,
      userId: this.options.userId,
    });
  }

  #writeSyncKey(syncKey: CryptoKey): Promise<void> {
    return this.options.persistForAccount(() =>
      writeHostSecretsSyncKey({
        filePath: this.options.syncKeyFilePath,
        accountUrl: this.options.accountUrl,
        userId: this.options.userId,
        syncKey,
      }),
    );
  }

  #writePendingRotation(
    syncKey: CryptoKey,
    pendingRotation: HostSecretsPendingRotation,
  ): Promise<void> {
    return this.options.persistForAccount(() =>
      writeHostSecretsPendingRotation({
        filePath: this.options.syncKeyFilePath,
        accountUrl: this.options.accountUrl,
        userId: this.options.userId,
        syncKey,
        pendingRotation,
      }),
    );
  }

  async beginPairing(): Promise<SyncKeyPairingRequest> {
    if (await this.#readSyncKey()) {
      throw new Error("This device already has the Host Secrets Sync Key");
    }
    const keys = await generatePairingKeyPair();
    this.#pendingRecipient = { keys };
    return {
      recipientDeviceId: this.options.deviceId,
      recipientPublicJwk: keys.publicJwk,
    };
  }

  async offerSyncKey(request: SyncKeyPairingRequest): Promise<SyncKeyPairingCode> {
    let syncKey = await this.#readSyncKey();
    if (!syncKey) {
      syncKey = await generateSyncKey();
      await this.#writeSyncKey(syncKey);
    }
    const wrapped = await wrapSyncKey({
      syncKey,
      recipientPublicJwk: request.recipientPublicJwk,
    });
    const verificationCode = await pairingVerificationCode({
      senderPublicJwk: wrapped.ephemeralPublicJwk,
      recipientPublicJwk: wrapped.recipientPublicJwk,
    });
    await this.options.api.putSyncKeyWrap({
      recipientDeviceId: request.recipientDeviceId,
      wrap: wrapped,
    });
    return { verificationCode };
  }

  async receiveSyncKey(): Promise<SyncKeyPairingCode> {
    const pending = this.#pendingRecipient;
    if (!pending) throw new Error("Start Sync-Key pairing on this device first");
    const { wrap } = await this.options.api.takeSyncKeyWrap(this.options.deviceId);
    const verificationCode = await pairingVerificationCode({
      senderPublicJwk: wrap.ephemeralPublicJwk,
      recipientPublicJwk: wrap.recipientPublicJwk,
    });
    pending.received = {
      wrapped: wrap,
      verificationCode,
      remainingAttempts: MAX_PAIRING_CONFIRMATION_ATTEMPTS,
    };
    return { verificationCode };
  }

  async confirmSyncKey(input: { readonly verificationCode: string }): Promise<void> {
    const pending = this.#pendingRecipient?.received;
    const keys = this.#pendingRecipient?.keys;
    if (!pending || !keys) throw new Error("Receive a Sync-Key wrap before confirming pairing");
    if (input.verificationCode !== pending.verificationCode) {
      pending.remainingAttempts -= 1;
      if (pending.remainingAttempts <= 0) {
        // Burn the whole pairing, not just the attempt: the wrap was single-delivery, so nothing is safe to retry against.
        this.#pendingRecipient = undefined;
        throw new PairingVerificationError(
          0,
          "Too many incorrect codes. Pairing was cancelled — start again on both devices. " +
            "If the codes kept differing, the request may not have come from the device you expect.",
        );
      }
      throw new PairingVerificationError(
        pending.remainingAttempts,
        `That code does not match. ${pending.remainingAttempts} ${
          pending.remainingAttempts === 1 ? "attempt" : "attempts"
        } left before pairing is cancelled.`,
      );
    }
    const syncKey = await unwrapSyncKey({
      wrapped: pending.wrapped,
      recipientPrivateKey: keys.privateKey,
    });
    await this.#writeSyncKey(syncKey);
    this.#pendingRecipient = undefined;
  }

  async #ownedHostSecretEntries(): Promise<readonly HostSecretEntry[]> {
    const { hosts } = await this.options.api.listHosts();
    const owned = hosts.filter(
      (host) => host.mine === true && host.ownerUserId === this.options.userId,
    );
    const rows = await Promise.all(
      owned.map(async (host): Promise<HostSecretEntry | null> => {
        const { secret } = await this.options.api.getHostSecret(host.id);
        if (!secret) return null;
        return {
          hostId: host.id,
          ownerUserId: host.ownerUserId,
          envelope: {
            ciphertext: secret.ciphertext,
            iv: secret.iv,
            version: secret.version,
          },
        };
      }),
    );
    return rows.filter((entry): entry is HostSecretEntry => entry !== null);
  }

  async #continueRotation(
    oldSyncKey: CryptoKey,
    initial: HostSecretsPendingRotation,
  ): Promise<void> {
    let pending = initial;
    if (!pending.revocationCompleted) {
      const { devices } = await this.options.api.listDevices();
      const target = devices.find((device) => device.id === pending.deviceId);
      if (target?.revokedAt === null) {
        await this.options.api.revokeDevice(pending.deviceId);
      }
      // The journal is written after the target was seen active; if absent/revoked now, the DELETE already completed (API returns 404).
      pending = { ...pending, revocationCompleted: true };
      await this.#writePendingRotation(oldSyncKey, pending);
    }

    while (pending.entries.length > 0) {
      const [entry, ...remaining] = pending.entries;
      if (!entry) break;
      const current = (await this.options.api.getHostSecret(entry.hostId)).secret;
      if (!current) {
        // Host deletion wins; keeping an entry that can never be uploaded would wedge this journal and block later device revocations.
        pending = { ...pending, entries: remaining };
        await this.#writePendingRotation(oldSyncKey, pending);
        continue;
      }
      const alreadyUploaded =
        current.version === entry.envelope.version &&
        current.ciphertext === entry.envelope.ciphertext &&
        current.iv === entry.envelope.iv;
      if (!alreadyUploaded) {
        let expectedVersion = entry.envelope.version - 1;
        let uploadEntry = entry;
        if (current.version !== expectedVersion) {
          const secret = await openHostSecret({
            syncKey: oldSyncKey,
            hostId: entry.hostId,
            ownerUserId: entry.ownerUserId,
            version: current.version,
            envelope: current,
          });
          uploadEntry = {
            ...entry,
            envelope: await sealHostSecret({
              syncKey: pending.nextSyncKey,
              hostId: entry.hostId,
              ownerUserId: entry.ownerUserId,
              version: current.version + 1,
              secret,
            }),
          };
          expectedVersion = current.version;
          // Persist the exact randomized envelope before upload so a crash after the CAS recognizes the write instead of using the old key.
          pending = { ...pending, entries: [uploadEntry, ...remaining] };
          await this.#writePendingRotation(oldSyncKey, pending);
        }
        await this.options.api.putHostSecret(uploadEntry.hostId, {
          expectedVersion,
          envelope: uploadEntry.envelope,
        });
      }
      pending = { ...pending, entries: remaining };
      await this.#writePendingRotation(oldSyncKey, pending);
    }

    await this.#writeSyncKey(pending.nextSyncKey);
  }

  async revokeDevice(deviceId: string): Promise<void> {
    if (deviceId === this.options.deviceId) {
      throw new Error("Revoke this device from another device that is paired so it can rotate");
    }
    let oldSyncKey = await this.#readSyncKey();
    const unfinished = await readHostSecretsPendingRotation({
      filePath: this.options.syncKeyFilePath,
      accountUrl: this.options.accountUrl,
      userId: this.options.userId,
    });
    if (unfinished) {
      if (!oldSyncKey) throw new Error("The Host Secrets rotation journal has no current key");
      await this.#continueRotation(oldSyncKey, unfinished);
      if (unfinished.deviceId === deviceId) return;
      oldSyncKey = await this.#readSyncKey();
    }

    const entries = await this.#ownedHostSecretEntries();
    if (entries.length === 0) {
      await this.options.api.revokeDevice(deviceId);
      return;
    }
    if (!oldSyncKey) {
      throw new Error("Pair this device before revoking another device with Host Secrets");
    }
    const { devices } = await this.options.api.listDevices();
    const target = devices.find((device) => device.id === deviceId && device.revokedAt === null);
    if (!target) throw new Error("Device not found or already revoked");
    const newSyncKey = await generateSyncKey();
    const rotated = await rotateHostSecrets({ oldSyncKey, newSyncKey, entries });
    const pending: HostSecretsPendingRotation = {
      deviceId,
      revocationCompleted: false,
      nextSyncKey: newSyncKey,
      entries: rotated,
    };
    await this.#writePendingRotation(oldSyncKey, pending);
    await this.#continueRotation(oldSyncKey, pending);
  }
}
