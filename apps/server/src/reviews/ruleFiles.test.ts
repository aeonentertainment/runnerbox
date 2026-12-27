import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { changedPaths } from "./diffPaths.ts";
import { entriesNamed } from "./gitObjects.ts";
import { readRuleFiles } from "./ruleFiles.ts";

const ENV = { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Someone", GIT_AUTHOR_EMAIL: "someone@example.com", GIT_COMMITTER_NAME: "Someone", GIT_COMMITTER_EMAIL: "someone@example.com" };

// A repository with `files` committed, its commit and a way to run git in it, removed after the test.
async function committed(t: TestContext, files: Readonly<Record<string, string>>, links: Readonly<Record<string, string>> = {}) {
  const repo = await mkdtemp(join(tmpdir(), "runnerbox-rule-files-"));
  const git = (args: ReadonlyArray<string>, input?: string | Buffer) => execFileSync("git", args, { cwd: repo, env: ENV, ...(input === undefined ? {} : { input }) }).toString().trim();
  git(["init", "--quiet", "."]);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  }
  for (const [path, target] of Object.entries(links)) await symlink(target, join(repo, path));
  git(["add", "."]);
  git(["commit", "--quiet", "--allow-empty", "-m", "base"]);
  t.after(() => rm(repo, { recursive: true, force: true }));
  return { repo, commit: git(["rev-parse", "HEAD"]), git };
}

const RULE = "- Every exported function says what it returns.\n";

test("the rule files searched are the base's, so directories a pull request adds can't crowd one out", async (t) => {
  const base = await committed(t, { "AGENTS.md": RULE, "src/AGENTS.md": RULE, "src/auth/AGENTS.md": RULE, "docs/AGENTS.md": RULE, "src/auth/login.ts": "" });
  const added = Array.from({ length: 64 }, (_, index) => `a${String(index).padStart(2, "0")}/yarn.lock`);
  const read = await readRuleFiles(base.repo, base.commit, [...added, "src/auth/login.ts"]);
  assert.deepEqual([read?.files.map((file) => file.path), read?.cut], [["AGENTS.md", "src/AGENTS.md", "src/auth/AGENTS.md"], []]);
});

test("a rule file of 19,000 characters is read whole, and rule files are cut at their own, larger limits", async (t) => {
  const base = await committed(t, { "AGENTS.md": "a".repeat(19_000), "src/AGENTS.md": "b".repeat(40_000), "src/x/AGENTS.md": "c".repeat(1_000), "src/x/y.ts": "" });
  const read = await readRuleFiles(base.repo, base.commit, ["src/x/y.ts"]);
  assert.deepEqual(read?.files.map((file) => [file.path, file.text.length]), [["AGENTS.md", 19_000], ["src/AGENTS.md", 29_000]]);
  assert.deepEqual(read?.cut, ["src/AGENTS.md was cut to 32,000 characters.", "src/AGENTS.md was cut where the rules reached 48,000 characters.", "src/x/AGENTS.md was left out: the rules reached 48,000 characters."]);
});

test("rule files under any directory name are read, and a repository without them has nothing to say", async (t) => {
  const named = await committed(t, { ".github/AGENTS.md": RULE, "@scope/pkg/CLAUDE.md": RULE, "sp ace/AGENTS.md": RULE });
  const read = await readRuleFiles(named.repo, named.commit, [".github/workflows/ci.yml", "@scope/pkg/index.ts", "sp ace/x.ts"]);
  assert.deepEqual([read?.files.map((file) => file.path), read?.cut], [[".github/AGENTS.md", "sp ace/AGENTS.md", "@scope/pkg/CLAUDE.md"], []]);
  const none = await committed(t, { "README.md": "x" });
  assert.equal(await readRuleFiles(none.repo, none.commit, [".github/workflows/ci.yml"]), null);
});

test("a rule file that's a link is left out and said", async (t) => {
  const base = await committed(t, { "AGENTS.md": RULE }, { "CLAUDE.md": "AGENTS.md" });
  assert.deepEqual(await readRuleFiles(base.repo, base.commit, ["a.ts"]), {
    commit: base.commit,
    files: [{ path: "AGENTS.md", text: RULE }],
    cut: ["CLAUDE.md was left out: it's a link or a submodule, not a file."],
  });
});

test("the list of rule files is cut past its bound, and the entries before it are whole", async (t) => {
  const base = await committed(t, Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`d${index}/AGENTS.md`, RULE])));
  const listed = await entriesNamed(base.repo, base.commit, ["AGENTS.md"], undefined, 1000);
  assert.ok(listed.ok && listed.value.cut && listed.value.entries.length > 0 && listed.value.entries.length < 40);
  assert.ok(listed.ok && listed.value.entries.every(({ path, file }) => /^d\d+\/AGENTS\.md$/.test(path) && file));
});

test("a rule file in a directory whose name isn't UTF-8 is still found for a change under it, and said when it can't be read", async (t) => {
  const base = await committed(t, { "AGENTS.md": RULE });
  const blob = base.git(["hash-object", "-w", "--stdin"], RULE);
  const inner = base.git(["mktree"], `100644 blob ${blob}\tAGENTS.md\n`);
  const root = base.git(["mktree"], Buffer.concat([Buffer.from(`100644 blob ${blob}\tAGENTS.md\n040000 tree ${inner}\tx`), Buffer.from([0xff]), Buffer.from("\n")]));
  const commit = base.git(["commit-tree", root, "-m", "not UTF-8"]);
  const read = await readRuleFiles(base.repo, commit, changedPaths('diff --git "a/x\\377/y.ts" "b/x\\377/y.ts"\n'));
  assert.deepEqual([read?.files.map((file) => file.path), read?.cut], [["AGENTS.md"], ["x�/AGENTS.md was left out: it couldn't be read as text."]]);
});
