import assert from "node:assert/strict";
import { test } from "node:test";
import { githubRepoOf } from "./local-repo.ts";

test("every way git names a GitHub remote gives owner/name", () => {
  for (const url of [
    "https://github.com/owner/name.git",
    "https://github.com/owner/name",
    "https://github.com/owner/name/",
    "https://user@github.com/owner/name.git",
    "git@github.com:owner/name.git",
    "git@github.com:owner/name",
    "ssh://git@github.com/owner/name.git",
    "ssh://git@github.com:22/owner/name.git",
    "ssh://git@ssh.github.com:443/owner/name.git",
    "git://github.com/owner/name.git\n",
  ]) {
    assert.equal(githubRepoOf(url), "owner/name", url);
  }
  assert.equal(githubRepoOf("git@github.com:owner/name.js.git"), "owner/name.js");
});

test("a remote on another host, or a path that isn't owner/name, gives none", () => {
  for (const url of ["https://gitlab.com/owner/name.git", "git@example.com:owner/name.git", "https://github.com/owner", "https://github.com/owner/name/extra", "git@github.com:owner/...git", "/srv/git/name.git"]) {
    assert.equal(githubRepoOf(url), null, url);
  }
});
