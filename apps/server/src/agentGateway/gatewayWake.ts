const GATEWAY_WAKE_PREFIX = "gateway-wake:";
const GATEWAY_WAKE_MESSAGE_SUFFIX = ":message";

export const MAX_GATEWAY_RESUME_CHAIN = 4;

export const gatewayWakeCommandId = (operationId: string) => `${GATEWAY_WAKE_PREFIX}${operationId}`;

export const gatewayWakeMessageId = (operationId: string) =>
  `${gatewayWakeCommandId(operationId)}${GATEWAY_WAKE_MESSAGE_SUFFIX}`;

export const gatewayWakeOperationId = (messageId: string | null | undefined): string | null =>
  messageId != null &&
  messageId.startsWith(GATEWAY_WAKE_PREFIX) &&
  messageId.endsWith(GATEWAY_WAKE_MESSAGE_SUFFIX) &&
  messageId.length > GATEWAY_WAKE_PREFIX.length + GATEWAY_WAKE_MESSAGE_SUFFIX.length
    ? messageId.slice(GATEWAY_WAKE_PREFIX.length, -GATEWAY_WAKE_MESSAGE_SUFFIX.length)
    : null;
