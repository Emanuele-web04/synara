import { ExecutionEnvironmentDescriptor } from "@synara/contracts";
import { Schema } from "effect";

const key = "synara:verified-controller:v1";
export function rememberVerifiedController(descriptor: ExecutionEnvironmentDescriptor): void {
  try {
    localStorage.setItem(key, JSON.stringify(descriptor));
  } catch {}
}
export function readVerifiedControllerForRecovery(): ExecutionEnvironmentDescriptor | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
