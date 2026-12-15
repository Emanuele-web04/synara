import { describe, expect, it } from "vitest";
import {
  createMigrationDivergenceConsentToken,
  serializeMigrationBackupSpaceStartupBlock,
  serializeMigrationDivergenceConsentChallenge,
  serializeMigrationSchemaTooNewStartupBlock,
  type MigrationBackupSpaceStartupBlock,
  type MigrationDivergenceConsentChallenge,
  type MigrationSchemaTooNewStartupBlock,
} from "@synara/shared/migrationRecovery";

import { BackendStartupBlockDetector } from "./backendStartupBlock";

const divergenceChallengeWithoutToken: Omit<MigrationDivergenceConsentChallenge, "consentToken"> = {
  version: 1,
  databasePath: "/data/state.sqlite",
  backupDirectory: "/data/state.sqlite.backups",
  sourceVersion: "imported-v90-from90",
  targetVersion: 96,
  firstDivergedId: 90,
  expectedName: "ProjectionThreadMessageTextSegments",
  recordedName: "AuthSessionRenewalPolicy",
  highWaterMark: 90,
  lineageFingerprint: "a".repeat(64),
};
const divergenceChallenge: MigrationDivergenceConsentChallenge = {
  ...divergenceChallengeWithoutToken,
  consentToken: createMigrationDivergenceConsentToken(divergenceChallengeWithoutToken),
};

const schemaTooNewBlock: MigrationSchemaTooNewStartupBlock = {
  version: 1,
  databasePath: "/data/state.sqlite",
  databaseMigrationId: 97,
  latestSupportedMigrationId: 96,
  recovery: {
    kind: "restore-available",
    backupPath: "/data/state.sqlite.backups/exact.sqlite",
    provenancePath: "/data/state.sqlite.migration-backup.json",
    backupMigrationId: 90,
  },
};

describe("BackendStartupBlockDetector", () => {
  it("recognizes a live database owner across output chunks", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("[13:46:08.637] ERROR: DatabaseLifecycle");
    detector.push(
      "LockedError: Database lifecycle is locked: owner pid 21610 is live (state.sqlite.lifecycle-lock)\n",
    );

    expect(detector.read()).toEqual({ kind: "database-locked", ownerPid: 21610 });
  });

  it("still classifies a database lock when owner metadata is unavailable", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("DatabaseLifecycleLockedError: refusing concurrent database access\n");

    expect(detector.read()).toEqual({ kind: "database-locked", ownerPid: null });
  });

  it("recognizes migration recovery as a relaunch-only startup block", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("MigrationRecoveryRequiredError: Migration recovery is required");

    expect(detector.read()).toEqual({ kind: "migration-recovery-required" });
  });

  it("extracts a divergence consent challenge across output chunks", () => {
    const detector = new BackendStartupBlockDetector();
    const serialized = serializeMigrationDivergenceConsentChallenge(divergenceChallenge);

    detector.push(`MigrationDivergenceConsentRequiredError: blocked\n${serialized.slice(0, 80)}`);
    detector.push(`${serialized.slice(80)}\n    at migrate`);

    expect(detector.read()).toEqual({
      kind: "migration-divergence-consent-required",
      challenge: divergenceChallenge,
    });
  });

  it("selects the final authoritative challenge from drained output", () => {
    const detector = new BackendStartupBlockDetector();
    const injectedWithoutToken = {
      ...divergenceChallengeWithoutToken,
      databasePath: "/injected/state.sqlite",
      backupDirectory: "/injected/state.sqlite.backups",
      recordedName: "InjectedMigration",
    };
    const injected = {
      ...injectedWithoutToken,
      consentToken: createMigrationDivergenceConsentToken(injectedWithoutToken),
    };

    detector.push(`${serializeMigrationDivergenceConsentChallenge(injected)}\n`);
    detector.push(`${serializeMigrationDivergenceConsentChallenge(divergenceChallenge)}\n`);

    expect(detector.read()).toEqual({
      kind: "migration-divergence-consent-required",
      challenge: divergenceChallenge,
    });
  });

  it("decodes split UTF-8 independently for stdout and stderr", () => {
    const detector = new BackendStartupBlockDetector();
    const challengeWithoutToken = {
      ...divergenceChallengeWithoutToken,
      recordedName: "Migrazione cafè",
    };
    const challenge = {
      ...challengeWithoutToken,
      consentToken: createMigrationDivergenceConsentToken(challengeWithoutToken),
    };
    const bytes = Buffer.from(`${serializeMigrationDivergenceConsentChallenge(challenge)}\n`);
    const splitAt = bytes.indexOf(Buffer.from("è")) + 1;

    detector.push(Buffer.from("🙂").subarray(0, 1), "stdout");
    detector.push(bytes.subarray(0, splitAt), "stderr");
    detector.push(bytes.subarray(splitAt), "stderr");
    detector.end("stderr");

    expect(detector.read()).toEqual({
      kind: "migration-divergence-consent-required",
      challenge,
    });
  });

  it("preserves a consent challenge larger than the general output buffer", () => {
    const detector = new BackendStartupBlockDetector();
    const challengeWithoutToken = {
      ...divergenceChallengeWithoutToken,
      recordedName:
        `prefix-${serializeMigrationDivergenceConsentChallenge(divergenceChallenge)}-` +
        "x".repeat(20_000),
    };
    const challenge = {
      ...challengeWithoutToken,
      consentToken: createMigrationDivergenceConsentToken(challengeWithoutToken),
    };
    const serialized = serializeMigrationDivergenceConsentChallenge(challenge);

    detector.push(`MigrationDivergenceConsentRequiredError: blocked\n${serialized.slice(0, 100)}`);
    detector.push(serialized.slice(100));

    expect(detector.read()).toEqual({
      kind: "migration-divergence-consent-required",
      challenge,
    });
  });

  it("recognizes a migration bundle identity mismatch", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push(
      "MigrationRuntimeIdentityMismatchError: desktop and server bundles were built from different migration sources\n",
    );

    expect(detector.read()).toEqual({ kind: "migration-runtime-identity-mismatch" });
  });

  it("extracts schema-too-new recovery before crash supervision retries", () => {
    const detector = new BackendStartupBlockDetector();
    const serialized = serializeMigrationSchemaTooNewStartupBlock(schemaTooNewBlock);

    detector.push(`MigrationSchemaTooNewError: blocked\n${serialized.slice(0, 70)}`);
    detector.push(`${serialized.slice(70)}\n    at migrate`);

    expect(detector.read()).toEqual({ kind: "migration-schema-too-new", block: schemaTooNewBlock });
  });

  it("fails closed instead of retrying a malformed structured block", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("SYNARA_MIGRATION_SCHEMA_TOO_NEW={not-json}\n");

    expect(detector.read()).toEqual({ kind: "migration-startup-block-invalid" });
  });

  it("rejects a valid structured block before parsing when it exceeds the safety cap", () => {
    const detector = new BackendStartupBlockDetector();
    const oversizedBlock: MigrationSchemaTooNewStartupBlock = {
      ...schemaTooNewBlock,
      recovery: {
        kind: "restore-available",
        backupPath: `/data/${"x".repeat(1_050_000)}.sqlite`,
        provenancePath: "/data/state.sqlite.migration-backup.json",
        backupMigrationId: 90,
      },
    };

    detector.push(serializeMigrationSchemaTooNewStartupBlock(oversizedBlock));

    expect(detector.read()).toEqual({ kind: "migration-startup-block-invalid" });
  });

  it("ignores output that arrives after readiness froze the detector", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("server ready\n");
    detector.freeze();
    detector.push("DatabaseLifecycleLockedError: refusing concurrent database access\n");
    detector.push(Buffer.from("MigrationRecoveryRequiredError: late\n", "utf8"), "stderr");
    detector.end("stdout");
    detector.end("stderr");

    expect(detector.read()).toBeNull();
  });

  it("keeps a classification made before readiness after freezing", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("MigrationRecoveryRequiredError: Migration recovery is required");
    detector.freeze();
    detector.freeze();
    detector.push("Error: address already in use\n");

    expect(detector.read()).toEqual({ kind: "migration-recovery-required" });
  });

  const backupSpaceBlock: MigrationBackupSpaceStartupBlock = {
    version: 1,
    requiredBytes: 137_363_456,
    availableBytes: 38_236_160,
    backupDirectory: "/data/state.sqlite.backups",
  };

  it("recognizes a backup that does not fit on the disk across output chunks", () => {
    const detector = new BackendStartupBlockDetector();
    const serialized = serializeMigrationBackupSpaceStartupBlock(backupSpaceBlock);

    detector.push(
      `[12:20:17.776] ERROR (#4): InsufficientMigrationBackupSpaceError: Not enough free disk space.\n${serialized.slice(0, 40)}`,
    );
    detector.push(`${serialized.slice(40)}\n    at assertBackupSpaceAvailable`);

    expect(detector.read()).toEqual({ kind: "migration-backup-space", block: backupSpaceBlock });
  });

  it("treats an unreadable backup-space record as an ordinary failed start", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("SYNARA_MIGRATION_BACKUP_SPACE={not-json}\n");

    // Never the invalid-block recovery flow: nothing here concerns the database.
    expect(detector.read()).toBeNull();
  });

  it("keeps a pending database recovery ahead of a backup-space record", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push(`${serializeMigrationBackupSpaceStartupBlock(backupSpaceBlock)}\n`);
    detector.push("MigrationRecoveryRequiredError: Migration recovery is required\n");

    expect(detector.read()).toEqual({ kind: "migration-recovery-required" });
  });

  it("ignores unrelated startup failures", () => {
    const detector = new BackendStartupBlockDetector();

    detector.push("Error: address already in use");

    expect(detector.read()).toBeNull();
  });
});
