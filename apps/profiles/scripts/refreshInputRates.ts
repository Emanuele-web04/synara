import { writeFile } from "node:fs/promises";
import { downloadJsonDocument } from "../../server/src/remoteJsonDocument";
import { LITELLM_PRICES_URL, parseRateTable } from "../../server/src/usagePricing";

const document = await downloadJsonDocument({
  url: LITELLM_PRICES_URL,
  timeoutMs: 15000,
  maxBytes: 32 * 1024 * 1024,
});
const table = parseRateTable(document);
if (table.size < 100) throw new Error("Incomplete LiteLLM price list");
const rates = Object.fromEntries(
  [...table.keys()].sort().map((key) => [key, table.get(key)!.input]),
);
const snapshot = { asOf: new Date().toISOString().slice(0, 10), rates };
await writeFile(
  new URL("../src/lib/inputRates.json", import.meta.url),
  JSON.stringify(snapshot, null, 2) + "\n",
);
