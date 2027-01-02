import assert from "node:assert/strict";
import { test } from "node:test";
import { partOfIssues } from "./partOf.ts";

test("a description's plain phrases name the issues it's part of, and a bare mention, another repository, a denial or an example doesn't", () => {
  const description = [
    "Part of #12, and related to #14.",
    "Towards https://github.com/Owner/Name/issues/15",
    "Refs: #16",
    "See #20, which this follows. Fixed in #21.",
    "Part of other/name#22. Part of https://github.com/other/name/issues/23.",
    "This is not part of #30, and isn't related to #31, and isn’t part of #34.",
    "<pre>Part of #35</pre>",
    "- A parent item\n    - Part of #36",
    "<!-- Part of #24 -->",
    "`Part of #25` and ``Part of #26``",
    "<code>Part of #27</code>",
    "    Part of #28",
    "~~~\nPart of #29\n~~~",
    "````\nPart of #32\n```\nPart of #33\n````",
    "Part of #7, this pull request itself.",
  ].join("\n");
  assert.deepEqual(partOfIssues(description, "owner/name", 7, 10), [12, 14, 15, 16, 36]);
  assert.deepEqual(partOfIssues(description, "owner/name", 7, 2), [12, 14]);
});
