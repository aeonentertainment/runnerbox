import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLEAN_TREE } from "./clean-tree.ts";

// Run as the test's own user, never root, on scratch folders.
const cleanTree = (...args: string[]) => spawnSync("perl", ["-e", CLEAN_TREE, ...args], { encoding: "utf8" });
const uid = String(process.getuid?.() ?? 0);

// A tree whose path runs far past what a whole path may hold, with a file at the bottom.
const deep = (top: string) =>
  spawnSync("perl", ["-e", 'chdir $ARGV[0] or die; for (1..400) { mkdir "d" x 200 or die; chdir "d" x 200 or die } open my $f, ">", "secret" or die', top]).status;

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "runnerbox-clean-"));
  const home = join(dir, "home");
  mkdirSync(home);
  return { dir, home, done: () => (cleanTree("empty", dir), rmSync(dir, { recursive: true, force: true })) };
};

test("a job's home is emptied however deep it goes, without following a link out of it", () => {
  const { dir, home, done } = scratch();
  assert.equal(deep(home), 0);
  mkdirSync(join(dir, "outside"));
  writeFileSync(join(dir, "outside", "keep"), "another account's\n");
  symlinkSync(join(dir, "outside"), join(home, "link"));
  linkSync(join(dir, "outside", "keep"), join(home, "hard"));

  assert.equal(cleanTree("empty", home).status, 0);
  assert.deepEqual(readdirSync(home), []);
  assert.equal(readFileSync(join(dir, "outside", "keep"), "utf8"), "another account's\n");
  done();
});

test("in a shared folder only the job user's own files go, and the check finds any left", () => {
  const { home: shared, done } = scratch();
  assert.equal(deep(shared), 0);
  const nobody = String(Number(uid) + 1);

  assert.equal(cleanTree("own", nobody, shared).status, 0);
  assert.equal(readdirSync(shared).length, 1);
  const left = cleanTree("owned", uid, shared);
  assert.equal(left.status, 1);
  assert.equal(left.stdout, `${shared}/${"d".repeat(200)}\n`);
  assert.equal(cleanTree("owned", nobody, shared).status, 0);

  assert.equal(cleanTree("own", uid, shared).status, 0);
  assert.deepEqual(readdirSync(shared), []);
  assert.equal(cleanTree("owned", uid, shared).status, 0);
  done();
});

const KEPT = ["Library/Containers", "Library/Group Containers", "Library/ContainerManager", "Library/Application Scripts", "Library/Mail"];

test("the home check passes an empty home, or the folders macOS keeps only while they can't be removed", () => {
  const { home, done } = scratch();
  const check = () => cleanTree("left", home, ...KEPT);
  assert.deepEqual([check().status, check().stdout], [0, ""]);

  // A kept folder that can go, goes, and what can go inside one does.
  mkdirSync(join(home, "Library", "Mail", "inbox"), { recursive: true });
  mkdirSync(join(home, "Library", "Containers", "app", "Data"), { recursive: true });
  writeFileSync(join(home, "Library", "Containers", "app", "Data", "stays"), "");
  writeFileSync(join(home, "Library", "Containers", "goes"), "");
  // What root can't remove, stood in for by a folder this user can't write to.
  chmodSync(join(home, "Library", "Containers", "app", "Data"), 0o500);
  const kept = check();
  assert.deepEqual([kept.status, kept.stdout], [0, `kept: ${home}/Library/Containers\n`]);
  assert.deepEqual(readdirSync(join(home, "Library")).sort(), ["Containers"]);
  assert.deepEqual(readdirSync(join(home, "Library", "Containers")), ["app"]);

  // Anything else is refused, as is the same kept folder at another depth.
  mkdirSync(join(home, "Library", "Caches"));
  assert.deepEqual([check().status, check().stdout.split("\n").at(-2)], [1, `${home}/Library/Caches`]);
  rmSync(join(home, "Library", "Caches"), { recursive: true });
  mkdirSync(join(home, "Containers"));
  assert.equal(check().status, 1);
  rmSync(join(home, "Containers"), { recursive: true });
  chmodSync(join(home, "Library", "Containers", "app", "Data"), 0o700);

  chmodSync(home, 0o000);
  const unreadable = check();
  chmodSync(home, 0o700);
  assert.equal(unreadable.status, 2);
  assert.match(unreadable.stdout, /home: cannot enter: /);
  done();
});

test("a folder the job locked goes too, with everything in it", { skip: process.platform !== "darwin" && "chflags is macOS's" }, () => {
  const { home, done } = scratch();
  mkdirSync(join(home, "locked"));
  writeFileSync(join(home, "locked", "cache"), "x");
  assert.equal(spawnSync("chflags", ["uchg", join(home, "locked", "cache"), join(home, "locked")]).status, 0);
  assert.equal(spawnSync("chflags", ["uappnd", join(home, "locked")]).status, 0);
  assert.equal(cleanTree("empty", home).status, 0);
  assert.deepEqual(readdirSync(home), []);
  done();
});

test("shared walks pass over other accounts' folders the job user can't enter, and names print safely", () => {
  const { home: shared, done } = scratch();
  mkdirSync(join(shared, "closed"));
  chmodSync(join(shared, "closed"), 0o000);
  const nobody = String(Number(uid) + 1);
  // As another account, the closed folder is passed over, where reading it would fail.
  assert.equal(cleanTree("owned", nobody, shared).status, 0);
  assert.equal(cleanTree("own", nobody, shared).status, 0);
  chmodSync(join(shared, "closed"), 0o700);
  rmSync(join(shared, "closed"), { recursive: true });

  writeFileSync(join(shared, "line\nbreak\u001b[2J"), "");
  assert.equal(cleanTree("owned", uid, shared).stdout, `${shared}/line?break?[2J\n`);
  done();
});
