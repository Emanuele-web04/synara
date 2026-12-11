import { parentPort, workerData } from "node:worker_threads";
import { resolveAvailableEditors, type EditorDefinition } from "./editorAppDiscovery.ts";

const port = parentPort;
if (!port) throw new Error("Editor discovery must run in a worker.");

const editors: ReadonlyArray<EditorDefinition> = workerData;
port.on("message", () => port.postMessage(resolveAvailableEditors(editors)));
