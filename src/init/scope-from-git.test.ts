import assert from "node:assert/strict";
import { test } from "node:test";
import { repoFromRemote } from "./scope-from-git.ts";

test("a clone's origin names its repository, over HTTPS or SSH, and anything else names none", () => {
  for (const url of ["https://github.com/owner/name.git\n", "https://github.com/owner/name", "git@github.com:owner/name.git", "ssh://git@github.com/owner/name.git"]) {
    assert.equal(repoFromRemote(url), "owner/name", url);
  }
  for (const url of ["https://gitlab.com/owner/name.git", "git@github.com:owner", "https://github.com/owner/name/extra"]) {
    assert.equal(repoFromRemote(url), null, url);
  }
});
