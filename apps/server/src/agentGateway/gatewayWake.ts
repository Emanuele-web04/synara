/**
 * Identity of the follow-up turn that resumes a creator once its delegated wave
 * has finished. The message id is the durable record that a turn was started by
 * a wake, which is how a chain of automatic resumes is counted.
 *
 * @module agentGateway/gatewayWake
 */
const GATEWAY_WAKE_PREFIX = "gateway-wake:";
const GATEWAY_WAKE_MESSAGE_SUFFIX = ":message";

/** Automatic resumes one human message may chain before the creator has to wait in-turn. */
export const MAX_GATEWAY_RESUME_CHAIN = 4;

export const gatewayWakeCommandId = (operationId: string) => `${GATEWAY_WAKE_PREFIX}${operationId}`;

export const gatewayWakeMessageId = (operationId: string) =>
  `${gatewayWakeCommandId(operationId)}${GATEWAY_WAKE_MESSAGE_SUFFIX}`;

/** The wave a message resumes, or null when the message is not a wake. */
export const gatewayWakeOperationId = (messageId: string | null | undefined): string | null =>
  messageId != null &&
  messageId.startsWith(GATEWAY_WAKE_PREFIX) &&
  messageId.endsWith(GATEWAY_WAKE_MESSAGE_SUFFIX) &&
  messageId.length > GATEWAY_WAKE_PREFIX.length + GATEWAY_WAKE_MESSAGE_SUFFIX.length
    ? messageId.slice(GATEWAY_WAKE_PREFIX.length, -GATEWAY_WAKE_MESSAGE_SUFFIX.length)
    : null;
