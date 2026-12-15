// Electron 43's Undici 7.29 can throw outside fetch when macOS rejects setTypeOfService; https://github.com/nodejs/undici/pull/5547
import { Agent, setGlobalDispatcher } from "undici";

setGlobalDispatcher(new Agent());
