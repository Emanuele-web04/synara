import { describe, expect, it } from "vitest";
import { MateServiceError } from "./mates/Services/MateService";
import { ChatRecapServiceError } from "./chatRecaps/Services/ChatRecapService";
import { toWsRpcError } from "./wsRpc";
import { SkillOperationError } from "./provider/skillsManager";
import {
  OrchestrationCommandInvariantError,
  OrchestrationCommandPreviouslyRejectedError,
  OrchestrationCommandTimeoutError,
  ProviderDeliveryRecoveryError,
} from "./orchestration/Errors";

describe("Alto access errors", () => {
  it.each([
    ["billing-pending", "BILLING_PENDING", true],
    ["billing-unavailable", "BILLING_UNAVAILABLE", true],
    ["sign-in-required", "SIGN_IN_REQUIRED", false],
    ["subscription-required", "SUBSCRIPTION_REQUIRED", false],
  ] as const)("preserves %s for Mates and Inbox", (code, wireCode, retryable) => {
    for (const ServiceError of [MateServiceError, ChatRecapServiceError]) {
      const error = new ServiceError({ code, message: "Access check" });
      expect(toWsRpcError(error, "Failed")).toMatchObject({ code: wireCode, retryable });
    }
  });
});

describe("orchestration RPC rejection evidence", () => {
  it.each([
    ["stop-required", "PROVIDER_DELIVERY_STOP_REQUIRED"],
    ["stop-unconfirmed", "PROVIDER_DELIVERY_STOP_UNCONFIRMED"],
  ] as const)("preserves the %s recovery refusal for native clients", (reason, code) => {
    const error = new ProviderDeliveryRecoveryError({ reason });
    expect(toWsRpcError(error, "Recovery failed")).toMatchObject({
      code,
      message: error.message,
      retryable: false,
    });
  });
  it.each([
    new OrchestrationCommandInvariantError({
      commandType: "thread.turn.start",
      detail: "Task is unavailable",
    }),
    new OrchestrationCommandPreviouslyRejectedError({
      commandId: "compact",
      detail: "Task was unavailable",
    }),
  ])("reports a proven rejection for $name", (error) => {
    expect(toWsRpcError(error, "Dispatch failed")).toMatchObject({
      code: "ORCHESTRATION_COMMAND_REJECTED",
      retryable: false,
    });
  });
  it.each([
    new OrchestrationCommandTimeoutError({
      commandId: "compact",
      commandType: "thread.turn.start",
      timeoutMs: 1000,
    }),
  ])("does not turn ambiguous errors into rejection evidence: $name", (error) => {
    expect(toWsRpcError(error, "Dispatch failed").code).toBeUndefined();
  });
});

describe("skill RPC errors", () => {
  it.each([
    ["CONFLICT", false],
    ["IO", true],
  ] as const)("maps %s with retryable=%s", (code, retryable) => {
    const error = new SkillOperationError(code, "Skill operation failed");
    expect(toWsRpcError(error, "Fallback")).toMatchObject({
      code: `SKILL_${code}`,
      retryable,
    });
  });
});
