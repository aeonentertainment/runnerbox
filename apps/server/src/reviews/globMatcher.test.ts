import assert from "node:assert/strict";
import { test } from "node:test";
import { globMatcher, type GlobStep } from "./globMatcher.ts";

// The reviewer's `list_files` glob: `**`, with or without a slash after it, crosses directories,
// `*` and `?` stay inside one name, and the whole path must match.
const listGlob = (glob: string) =>
  globMatcher(
    glob.split(/(\*\*\/?|\*|\?)/).map((part): GlobStep => (part.startsWith("**") ? { kind: "any" } : part === "*" ? { kind: "star" } : part === "?" ? { kind: "one" } : { kind: "text", text: part })),
    { coversInside: false },
  );

// The regular expression `list_files` uses today, with `s` so `.*` crosses a line feed too.
const listRegExp = (glob: string) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*")}$`, "s");

test("the list_files glob compiled to steps matches as its regular expression does, on many random globs and paths", () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const made = (parts: ReadonlyArray<string>, most: number) => Array.from({ length: random(most) }, () => parts[random(parts.length)]).join("");
  for (let round = 0; round < 20_000; round += 1) {
    const glob = made(["a", "b", "/", "*", "**", "**/", "?", ".", "("], 8);
    const path = made(["a", "b", "/", ".", "(", "\n"], 10);
    assert.equal(listGlob(glob)(path), listRegExp(glob).test(path), `${JSON.stringify(glob)} on ${JSON.stringify(path)}`);
  }
});

test("globs that make a backtracking matcher run for minutes match a long path at once", () => {
  const path = "a".repeat(4_000);
  const started = performance.now();
  assert.equal(listGlob(`${"**a".repeat(30)}**b`)(path), false);
  assert.equal(listGlob(`${"*a".repeat(30)}*b`)(path), false);
  assert.equal(listGlob(`${"*a".repeat(30)}*`)(path), true);
  assert.ok(performance.now() - started < 1_000, `took ${Math.round(performance.now() - started)} ms`);
});

test("a budget, once spent, stops matching at once", () => {
  const budget = { left: 1_000 };
  const matches = globMatcher([{ kind: "star" }, { kind: "text", text: "b" }], { coversInside: false, budget });
  assert.equal(matches("a".repeat(2_000)), false);
  assert.ok(budget.left <= 0);
  assert.equal(matches("b"), false);
});
