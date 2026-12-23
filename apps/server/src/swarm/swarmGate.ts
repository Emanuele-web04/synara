import { SWARMS_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { isServerBetaFeatureEnabled } from "../betaFeatureGate";

export const SWARMS_UNAVAILABLE_MESSAGE = "Swarms are unavailable on this host.";

export const isServerSwarmsEnabled = (): boolean => isServerBetaFeatureEnabled(SWARMS_BETA_FEATURE);
