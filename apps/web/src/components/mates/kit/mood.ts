// FILE: mood.ts
// Purpose: What a mate is doing, as its face shows it (the mascots').
// Layer: SynMate kit
// Exports: MascotMood

/**
 * idle, working (running), waiting for the user, done (its work finished), paused (asleep),
 * happy (saying hi: the eyes curve up into ^ ^).
 */
export type MascotMood = "idle" | "working" | "waiting" | "done" | "paused" | "happy";
