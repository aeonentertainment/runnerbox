import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { entriesAmong } from "./gitObjects.ts";
import { MAX_RULE_DIRS, readRuleFiles, ruleDirectories } from "./ruleFiles.ts";

test("the directories searched for rule files are plain and bounded in depth and number, and the rest is said", () => {
  const deep = ruleDirectories([`${"a/".repeat(1500)}x.ts`, "src/café/x.ts", "../x.ts"]);
  // The root first, then by depth, down to 20 directories deep and no further.
  assert.deepEqual(deep.dirs, ["", "a/", "src/", ...Array.from({ length: 19 }, (_, depth) => "a/".repeat(depth + 2))]);
  assert.deepEqual(deep.cut, ["3 changed files are under a directory deeper than 20 or named with more than letters, digits, dots, dashes and underscores, which wasn't searched for rule files."]);
  const wide = ruleDirectories(Array.from({ length: 100 }, (_, index) => `d${index}/x.ts`));
  assert.deepEqual([wide.dirs.length, wide.dirs[0], wide.cut], [MAX_RULE_DIRS, "", [`${101 - MAX_RULE_DIRS} directories past the first ${MAX_RULE_DIRS} weren't searched for rule files.`]]);
});

test("a rule file that's a link is left out and said, and no path git is asked about fails the rest", async () => {
  const repo = await mkdtemp(join(tmpdir(), "runnerbox-rule-files-"));
  try {
    const git = (...args: ReadonlyArray<string>) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Someone", GIT_AUTHOR_EMAIL: "someone@example.com", GIT_COMMITTER_NAME: "Someone", GIT_COMMITTER_EMAIL: "someone@example.com" } }).trim();
    git("init", "--quiet", ".");
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, "AGENTS.md"), "- Every exported function says what it returns.\n");
    await symlink("../AGENTS.md", join(repo, "src", "CLAUDE.md"));
    git("add", ".");
    git("commit", "--quiet", "-m", "rules");
    const commit = git("rev-parse", "HEAD");
    assert.deepEqual(await readRuleFiles(repo, commit, ["src/a.ts"]), {
      commit,
      files: [{ path: "AGENTS.md", text: "- Every exported function says what it returns.\n" }],
      cut: ["src/CLAUDE.md was left out: it's a link, a directory or a submodule, not a file."],
    });
    // Paths git can't take are in no commit, and the rest is still listed.
    assert.deepEqual(await entriesAmong(repo, commit, ["../AGENTS.md", "./AGENTS.md", "src//CLAUDE.md", "a\0b", "AGENTS.md"]), { ok: true, value: [{ path: "AGENTS.md", file: true }] });
    // Arguments longer than the system takes fail the listing, never throw.
    assert.equal((await entriesAmong(repo, commit, ["x".repeat(3_000_000)])).ok, false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
