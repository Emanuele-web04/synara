import { defineConfig, defineDocs } from "fumadocs-mdx/config";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: {
      includeProcessedMarkdown: true,
    },
    // Needs VERCEL_DEEP_CLONE=true on Vercel to see git history.
    lastModified: true,
  },
});

export default defineConfig();
