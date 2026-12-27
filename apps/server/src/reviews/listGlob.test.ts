import assert from "node:assert/strict";
import { test } from "node:test";
import { listGlob } from "./listGlob.ts";

const matches = (glob: string, path: string) => listGlob(glob, { left: 1_000_000 })(path);

test("a list_files glob matches whole paths: ** crosses directories, **/ may be none, * and ? stay in one name", () => {
  assert.deepEqual(["src/x.ts", "src/a/b/x.ts", "srcx.ts", "lib/x.ts"].map((path) => matches("src/**/x.ts", path)), [true, true, false, false]);
  assert.deepEqual(["a.ts", "src/a.ts"].map((path) => matches("*.ts", path)), [true, false]);
  assert.deepEqual(["src/a.ts", "src/deep/a.ts"].map((path) => matches("src/**", path)), [true, true]);
  assert.deepEqual(["a1.ts", "a12.ts", "a/.ts"].map((path) => matches("a?.ts", path)), [true, false, false]);
  assert.equal(matches("src/[x].ts", "src/[x].ts"), true);
});

test("a glob built to make a backtracking matcher hang answers at once", () => {
  const started = Date.now();
  assert.equal(listGlob(`${"**a".repeat(12)}**b`, { left: 20_000_000 })("a".repeat(120)), false);
  assert.ok(Date.now() - started < 1000);
});

test("a listing whose glob spends its budget says it was cut short, rather than passing for a short list", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { listPaths } = await import("./gitObjects.ts");
  const root = await mkdtemp(join(tmpdir(), "runnerbox-list-glob-"));
  try {
    await Promise.all(Array.from({ length: 1500 }, (_, index) => writeFile(join(root, `${"a".repeat(240)}${index}`), "")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.email=x@example.com", "-c", "user.name=x", "commit", "--quiet", "-m", "files");
    const listed = await listPaths(root, git("rev-parse", "HEAD"), `${"**a".repeat(60)}**b`);
    assert.deepEqual(listed, { ok: false, why: "That glob took too long to match against every path, so the listing was cut short. Make the glob simpler or narrower." });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
