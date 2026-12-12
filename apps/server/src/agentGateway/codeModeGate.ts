// FILE: codeModeGate.ts
// Purpose: The kill switch for agent Code Mode. When it is off the gateway serves its ordinary
//          catalog again: `synara_run_code` is neither advertised nor callable, and no program
//          runs at all. What a program may do once it runs is unchanged — this flag never reaches
//          the interpreter, the tool catalog's contents, or any prompt.
// Layer: Runtime gate (read by the agent gateway where it builds its transport)
// Exports: CODE_MODE_DISABLED_ENV, isServerCodeModeEnabled

export const CODE_MODE_DISABLED_ENV = "SYNARA_CODE_MODE_DISABLED";

/**
 * Code Mode is on unless this host sets the env var to "1". The gateway reads this once, when it
 * builds the transport, so a running session finishes on the mode it started with.
 */
export const isServerCodeModeEnabled = (): boolean => process.env[CODE_MODE_DISABLED_ENV] !== "1";
