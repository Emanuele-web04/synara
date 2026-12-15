// The ChatGPT id token is unverified: it labels the account and must never decide authorization.

import { decodeJwtClaims } from "../jwtClaims";
import { asRecord, asString } from "../providerUsage/parse";

export interface CodexAccountIdentity {
  readonly email?: string;
  readonly planType?: string;
}

const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

export function isCodexApiKeyAuthRecord(auth: Record<string, unknown>): boolean {
  const mode = asString(auth.auth_mode ?? auth.authMode)?.toLowerCase();
  const apiKey = asString(auth.OPENAI_API_KEY ?? auth.openai_api_key ?? auth.apiKey);
  const hasTokenRecord = asRecord(auth.tokens) !== null && !Array.isArray(auth.tokens);
  return mode === "apikey" || mode === "api-key" || (apiKey !== undefined && !hasTokenRecord);
}

export function codexAccountIdentityFromAuthRecord(record: unknown): CodexAccountIdentity {
  const auth = asRecord(record);
  if (!auth || isCodexApiKeyAuthRecord(auth)) return {};
  const tokens = asRecord(auth.tokens);
  const payload = decodeJwtClaims(asString(tokens?.id_token ?? tokens?.idToken));
  if (!payload) return {};
  const email = asString(payload.email);
  const planType = asString(asRecord(payload[OPENAI_AUTH_CLAIM])?.chatgpt_plan_type);
  return { ...(email ? { email } : {}), ...(planType ? { planType } : {}) };
}
