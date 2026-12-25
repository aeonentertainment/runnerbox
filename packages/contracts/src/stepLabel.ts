// A step's name as a page or sentence shows it: an action pinned to a full commit, as in
// "Run actions/checkout@de0fac2e…", reads as the action alone, while a tag such as @v4 stays. The
// name itself is kept as GitHub sent it, so steps still match by it.
export const stepLabel = (name: string) => name.replace(/@[0-9a-f]{40}\b/g, "");
