import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { ReviewFinding } from "@runnerbox/contracts";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useTheme } from "../../hooks/useTheme.ts";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible.tsx";

// Drawn without WebAssembly, which the hosted page's policy refuses, and in the app's own surfaces.
// A finding drawn under its line sits on the page's own background, apart from the code and from
// the marking of the selected finding's lines.
const OPTIONS = {
  diffStyle: "unified",
  overflow: "wrap",
  preferredHighlighter: "shiki-js",
  theme: { dark: "github-dark-high-contrast", light: "github-light-high-contrast" },
  unsafeCSS: ":host { --diffs-bg: var(--card); --diffs-bg-addition-override: color-mix(in srgb, var(--success) 10%, var(--card)); --diffs-bg-deletion-override: color-mix(in srgb, var(--destructive) 12%, var(--card)); --diffs-font-size: 12.5px; --diffs-line-height: 20px; border-radius: var(--radius-lg); overflow: clip; --diffs-bg-selection-override: color-mix(in srgb, var(--foreground) 9%, var(--card)); --diffs-bg-selection-number-override: color-mix(in srgb, var(--foreground) 14%, var(--card)); --diffs-selection-number-fg: var(--foreground); } [data-line-annotation], [data-gutter-buffer=annotation] { background: var(--background) !important; }",
} as const;

export type LineFindings = { readonly line: number; readonly findings: ReadonlyArray<ReviewFinding> };

// The change a review read, each finding drawn under its line by `render`, inside its file, so a
// long diff mounts a finding only with the file it's in. `at` gives a file's findings by line.
// Files with findings come first, each saying how many; the rest wait folded. `selected` marks its
// lines.
export default function ReviewedDiff({ diff, at, render, selected }: { diff: string; at: (path: string) => ReadonlyArray<LineFindings>; render: (finding: ReviewFinding) => ReactNode; selected: ReviewFinding | null }) {
  const files = useMemo(() => parsePatchFiles(diff).flatMap((patch) => patch.files), [diff]);
  const options = { ...OPTIONS, themeType: useTheme() };
  const found = files.filter((file) => at(file.name).length > 0);
  const rest = files.filter((file) => !found.includes(file));
  const draw = (file: FileDiffMetadata) => {
    const lines = at(file.name);
    const count = lines.reduce((sum, each) => sum + each.findings.length, 0);
    return (
      <FileDiff
        key={file.name}
        fileDiff={file}
        options={options}
        lineAnnotations={lines.map(({ line, findings }) => ({ side: "additions" as const, lineNumber: line, metadata: findings }))}
        renderAnnotation={({ metadata, lineNumber }) => (
          <div className="flex flex-col">
            {metadata.length > 1 ? <p className="bg-background px-3 pt-2 font-sans text-muted-foreground text-xs">{metadata.length} on line {lineNumber}</p> : null}
            {metadata.map((finding) => render(finding))}
          </div>
        )}
        renderHeaderMetadata={() => (count > 0 ? <span className="font-sans text-muted-foreground text-xs">{count === 1 ? "1 finding" : `${count} findings`}</span> : null)}
        selectedLines={selected && selected.path === file.name && count > 0 ? { start: selected.startLine, end: selected.endLine, side: "additions" } : null}
      />
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {found.map(draw)}
      {rest.length > 0 && found.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
            {rest.length === 1 ? "1 more file" : `${rest.length} more files`}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="flex flex-col gap-4 pt-3">{rest.map(draw)}</div>
          </CollapsiblePanel>
        </Collapsible>
      ) : (
        rest.map(draw)
      )}
    </div>
  );
}
