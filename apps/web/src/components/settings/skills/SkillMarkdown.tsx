// Skill files are untrusted. Keep previews inert, including remote images.
import Markdown from "react-markdown";
export default function SkillMarkdown({ source }: { source: string }) {
  return (
    <div className="min-h-56 space-y-3 break-words rounded-xl border border-border p-4 text-ui leading-relaxed [&_h1]:text-ui-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_code]:font-mono [&_code]:text-ui-sm">
      <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>
        {source.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "")}
      </Markdown>
    </div>
  );
}
