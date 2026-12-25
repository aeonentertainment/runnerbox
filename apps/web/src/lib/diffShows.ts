import type { FileDiffMetadata } from "@pierre/diffs";

// Whether the diff shows `line` of `path` on its new side, read from the files and hunks the diff
// renderer parsed, so a finding is placed only where the renderer draws its line.
export const diffShows = (files: ReadonlyArray<FileDiffMetadata>, path: string, line: number) =>
  files.some((file) => file.name === path && file.hunks.some((hunk) => line >= hunk.additionStart && line < hunk.additionStart + hunk.additionCount));
