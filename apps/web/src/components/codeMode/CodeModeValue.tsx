// FILE: CodeModeValue.tsx
// Purpose: Structured rendering of a program's value — kinds are labelled and
//          containers expand, instead of dumping a JSON string at the reader.
// Layer: Web code-mode presentational component.
// Exports: CodeModeValueView

import { useState } from "react";

import type { CodeModeValue } from "@synara/contracts";

import { cn } from "~/lib/utils";

const MAX_CHILDREN = 200;

function primitiveClass(kind: string): string {
  switch (kind) {
    case "string":
      return "text-emerald-600 dark:text-emerald-400";
    case "number":
      return "text-sky-600 dark:text-sky-400";
    case "boolean":
      return "text-amber-600 dark:text-amber-400";
    case "null":
      return "text-muted-foreground italic";
    default:
      return "text-foreground";
  }
}

function Primitive({ value }: { value: unknown }) {
  if (value === null || value === undefined)
    return <span className="text-muted-foreground italic">null</span>;
  if (typeof value === "string") {
    const shown = value.length > 2_000 ? `${value.slice(0, 2_000)}…` : value;
    return <span className={primitiveClass("string")}>{JSON.stringify(shown)}</span>;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return <span className={primitiveClass(typeof value)}>{String(value)}</span>;
  }
  return <span>{String(value)}</span>;
}

function Node({ name, value, depth }: { name: string | null; value: unknown; depth: number }) {
  const isContainer = typeof value === "object" && value !== null;
  const [open, setOpen] = useState(depth < 1);
  const entries = isContainer
    ? Array.isArray(value)
      ? value.slice(0, MAX_CHILDREN).map((item, index) => [String(index), item] as const)
      : Object.entries(value as Record<string, unknown>).slice(0, MAX_CHILDREN)
    : [];
  const label = name === null ? null : <span className="text-muted-foreground">{name}: </span>;

  if (!isContainer) {
    return (
      <div className="font-mono text-ui-xs leading-5">
        {label}
        <Primitive value={value} />
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const summary = isArray ? `Array(${entries.length})` : `{${entries.length}}`;
  return (
    <div className="font-mono text-ui-xs leading-5">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="text-left hover:underline"
        aria-expanded={open}
      >
        {label}
        <span className="text-muted-foreground">
          {open
            ? isArray
              ? "["
              : "{"
            : `${isArray ? "[" : "{"} ${summary} ${isArray ? "]" : "}"}`}
        </span>
      </button>
      {open ? (
        <div className="ml-3 border-l border-border/50 pl-2">
          {entries.length === 0 ? (
            <span className="text-muted-foreground">empty</span>
          ) : (
            entries.map(([key, item]) => (
              <Node key={key} name={key} value={item} depth={depth + 1} />
            ))
          )}
          {isArray && (value as ReadonlyArray<unknown>).length > MAX_CHILDREN ? (
            <div className="text-muted-foreground">…{MAX_CHILDREN} shown</div>
          ) : null}
          <span className="text-muted-foreground">{isArray ? "]" : "}"}</span>
        </div>
      ) : null}
    </div>
  );
}

export function CodeModeValueView({
  value,
  className,
}: {
  readonly value: CodeModeValue;
  readonly className?: string;
}) {
  return (
    <div className={cn("rounded-md border border-border/60 bg-muted/30 px-3 py-2", className)}>
      <div className="mb-1 text-ui-xs uppercase tracking-wide text-muted-foreground">
        {value.kind}
      </div>
      <Node name={null} value={value.json} depth={0} />
    </div>
  );
}
