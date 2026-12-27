import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesAny } from "./pathPatterns.ts";

test("ignore patterns follow .gitignore: any depth unless anchored, a directory covers what's inside", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["dist", "dist/app.js", true],
    ["dist", "apps/web/dist/app.js", true],
    ["dist/", "apps/dist/a.js", true],
    ["/dist", "apps/web/dist/app.js", false],
    ["/dist", "dist/app.js", true],
    ["*.lock", "a/b/yarn.lock", true],
    ["*.lock", "a/lockfile", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false],
    ["src/*.ts", "apps/src/a.ts", false],
    ["src/**/*.ts", "src/deep/er/a.ts", true],
    ["**/generated", "a/generated/x.ts", true],
    ["docs/**", "docs/a/b.md", true],
    ["a?.ts", "ab.ts", true],
    ["a?.ts", "a/.ts", false],
    ["a+b(c).ts", "a+b(c).ts", true],
    ["  ", "anything", false],
  ];
  for (const [pattern, path, expected] of cases) assert.equal(matchesAny([pattern])(path), expected, `${pattern} on ${path}`);
});

// The regular expression the matcher replaced, with `s` so its `.*` crosses a line feed in a path
// too: the one way the matcher meant to differ.
const replaced = (pattern: string) => {
  const trimmed = pattern.trim().replace(/\/+$/, "");
  const anchored = trimmed.startsWith("/") || trimmed.slice(0, -1).includes("/");
  const body = trimmed
    .replace(/^\//, "")
    .split(/(\*\*\/|\/\*\*$|\*\*|\*|\?)/)
    .map((part) => ({ "**/": "(?:.*/)?", "/**": "/.*", "**": ".*", "*": "[^/]*", "?": "[^/]" })[part] ?? part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}(?:/.*)?$`, "s");
};

test("ignore patterns match as the regular expressions they replaced did, on many random patterns and paths", () => {
  let seed = 42;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const made = (parts: ReadonlyArray<string>, most: number) => Array.from({ length: random(most) }, () => parts[random(parts.length)]).join("");
  for (let round = 0; round < 20_000; round += 1) {
    const pattern = made(["a", "b", "/", "*", "**", "?", ".", "+", " ", "**/", "/**"], 8);
    if (pattern.trim().replace(/\/+$/, "") === "") continue;
    const path = made(["a", "b", "/", ".", "+", "\n", "ab"], 10);
    assert.equal(matchesAny([pattern])(path), replaced(pattern).test(path), `${JSON.stringify(pattern)} on ${JSON.stringify(path)}`);
  }
});
