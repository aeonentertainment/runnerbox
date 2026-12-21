import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { ReviewFinding } from "@runnerbox/contracts";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useRoomForNotes } from "../../hooks/useRoomForNotes.ts";
import { useTheme } from "../../hooks/useTheme.ts";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible.tsx";
import { FindingBlock } from "./FindingBlock.tsx";
import { MarginNote } from "./MarginNote.tsx";

const shows = (file: FileDiffMetadata, line: number) => file.hunks.some((hunk) => line >= hunk.additionStart && line < hunk.additionStart + hunk.additionCount);
const lineName = (index: number) => `--finding-line-${index}`;
const noteName = (index: number) => `--finding-note-${index}`;

// Drawn without WebAssembly, which the hosted page's policy refuses, and in the app's own surfaces.
const OPTIONS = {
  diffStyle: "unified",
  overflow: "wrap",
  preferredHighlighter: "shiki-js",
  theme: { dark: "github-dark-high-contrast", light: "github-light-high-contrast" },
  unsafeCSS: ":host { --diffs-bg: var(--card); --diffs-bg-addition-override: color-mix(in srgb, var(--success) 10%, var(--card)); --diffs-bg-deletion-override: color-mix(in srgb, var(--destructive) 12%, var(--card)); --diffs-font-size: 12.5px; --diffs-line-height: 20px; border-radius: var(--radius-lg); overflow: clip; }",
} as const;

// The change a review read, with each finding in the margin of its line. Files with findings come
// first and the rest wait folded. A finding on a line the diff doesn't show is told above it, with
// its own lines. `action` is what the owner can do about a finding. `merged` when the review ran
// after its pull request merged.
export default function ReviewedDiff({ diff, findings, merged, action }: { diff: string; findings: ReadonlyArray<ReviewFinding>; merged: boolean; action: (finding: ReviewFinding) => ReactNode }) {
  const files = useMemo(() => parsePatchFiles(diff).flatMap((patch) => patch.files), [diff]);
  const [pointed, setPointed] = useState<ReviewFinding | null>(null);
  const found = files.flatMap((file) => {
    const inFile = findings.filter((finding) => finding.path === file.name && shows(file, finding.endLine)).toSorted((a, b) => a.endLine - b.endLine);
    return inFile.length > 0 ? [{ file, findings: inFile }] : [];
  });
  const placed = found.flatMap((each) => each.findings);
  const { box, height } = useRoomForNotes(placed.map((finding) => `${finding.path}:${finding.startLine}:${finding.title}`).join("\n"));
  const rest = files.filter((file) => !found.some((each) => each.file === file));
  const options = { ...OPTIONS, themeType: useTheme() };
  const other = rest.map((file) => <FileDiff key={file.name} fileDiff={file} options={options} />);
  return (
    <div className="flex flex-col gap-4">
      {findings
        .filter((finding) => !placed.includes(finding))
        .map((finding) => (
          <FindingBlock key={`${finding.path}:${finding.startLine}:${finding.title}`} finding={finding} merged={merged} action={action(finding)} />
        ))}
      {found.length > 0 ? (
        <div ref={box} className="margin-notes" style={{ minHeight: height }}>
          {/* Its own height, not its box's, so drawing the diff is a change of size that can be seen. */}
          <div className="flex min-w-0 flex-col gap-4 self-start">
            {found.map(({ file, findings: inFile }) => (
              <FileDiff
                key={file.name}
                fileDiff={file}
                options={options}
                lineAnnotations={inFile.map((finding) => ({ side: "additions", lineNumber: finding.endLine, metadata: placed.indexOf(finding) }))}
                renderAnnotation={({ metadata }) => <span className="block h-0" style={{ anchorName: lineName(metadata) }} />}
                selectedLines={pointed && inFile.includes(pointed) ? { start: pointed.startLine, end: pointed.endLine, side: "additions" } : null}
              />
            ))}
          </div>
          <aside aria-label="Findings">
            {placed.map((finding, index) => (
              <MarginNote
                key={`${finding.path}:${finding.startLine}:${finding.title}`}
                finding={finding}
                merged={merged}
                line={lineName(index)}
                name={noteName(index)}
                above={index > 0 ? noteName(index - 1) : undefined}
                onPoint={() => setPointed(finding)}
                action={action(finding)}
              />
            ))}
          </aside>
        </div>
      ) : null}
      {rest.length > 0 && found.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
            {rest.length === 1 ? "1 more file" : `${rest.length} more files`}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="flex flex-col gap-4 pt-3">{other}</div>
          </CollapsiblePanel>
        </Collapsible>
      ) : (
        other
      )}
    </div>
  );
}
