import { Schema } from "effect";
import { OtpAuthenticateRequest } from "./account";

/** Admission failures for subscriptions to host features that require Alto. */
export const ALTO_ACCESS_ERROR_CODES = {
  "subscription-required": "SUBSCRIPTION_REQUIRED",
  "sign-in-required": "SIGN_IN_REQUIRED",
  "billing-pending": "BILLING_PENDING",
  "billing-unavailable": "BILLING_UNAVAILABLE",
} as const;

/** Billing is separate from account ownership and device authorization. */
export const AccountBillingEnvironment = Schema.Literals(["sandbox", "production"]);
export type AccountBillingEnvironment = typeof AccountBillingEnvironment.Type;
export const AccountBillingInterval = Schema.Literals(["month", "year"]);
export type AccountBillingInterval = typeof AccountBillingInterval.Type;
export const AccountBillingCheckoutRequest = Schema.Struct({
  interval: AccountBillingInterval,
});
export type AccountBillingCheckoutRequest = typeof AccountBillingCheckoutRequest.Type;
export const AccountWebCheckoutRequest = Schema.Struct({
  ...OtpAuthenticateRequest.fields,
  ...AccountBillingCheckoutRequest.fields,
});
export const AccountBillingPlan = Schema.Struct({
  interval: AccountBillingInterval,
  /** Integer in the currency's smallest unit; never a formatted display price. */
  amountMinor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
});
export const AccountBillingStatus = Schema.Struct({
  provider: Schema.Literal("polar"),
  environment: AccountBillingEnvironment,
  available: Schema.Boolean,
  access: Schema.Literals(["none", "granted"]),
  subscriptionStatus: Schema.NullOr(Schema.String),
  validUntil: Schema.NullOr(Schema.String),
  cancelAtPeriodEnd: Schema.Boolean,
  checkedAt: Schema.NullOr(Schema.String),
  canCheckout: Schema.Boolean,
  canManage: Schema.Boolean,
  plans: Schema.Array(AccountBillingPlan),
});
export type AccountBillingStatus = typeof AccountBillingStatus.Type;
export const AccountBillingRedirect = Schema.Struct({
  url: Schema.String,
  environment: AccountBillingEnvironment,
});
export type AccountBillingRedirect = typeof AccountBillingRedirect.Type;
