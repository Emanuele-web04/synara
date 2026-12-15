import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// No persistent profile cache: hiding a profile must hide its page and preview on the next request.
export default defineCloudflareConfig({});
