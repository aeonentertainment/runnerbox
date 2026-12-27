import assert from "node:assert/strict";
import { test } from "node:test";
import { expandBraces } from "./braceGlobs.ts";

test("braces expand as a shell's do, in the shapes reviewers write", () => {
  assert.deepEqual(expandBraces("src/**/*.{ts,tsx,md}"), ["src/**/*.ts", "src/**/*.tsx", "src/**/*.md"]);
  assert.deepEqual(expandBraces("app/{*,src/**,test/**,README.md}"), ["app/*", "app/src/**", "app/test/**", "app/README.md"]);
  assert.deepEqual(expandBraces("build/{react-navigation/native,global-state}/**/*.js"), ["build/react-navigation/native/**/*.js", "build/global-state/**/*.js"]);
  assert.deepEqual(expandBraces("build/**/*{getRoutes,sortRoutes}*.js"), ["build/**/*getRoutes*.js", "build/**/*sortRoutes*.js"]);
  assert.deepEqual(expandBraces("src/{a,b}/x.{ts,tsx}"), ["src/a/x.ts", "src/a/x.tsx", "src/b/x.ts", "src/b/x.tsx"]);
  assert.deepEqual(expandBraces("a/{b,{c,d}}/e"), ["a/b/e", "a/c/e", "a/d/e"]);
});

test("an unmatched brace, or one with a single item, stays literal, and past 32 patterns a glob is refused", () => {
  assert.deepEqual(expandBraces("{x}.ts"), ["{x}.ts"]);
  assert.deepEqual(expandBraces("a{b,c"), ["a{b,c"]);
  assert.deepEqual(expandBraces("src/**/*.ts"), ["src/**/*.ts"]);
  assert.equal(expandBraces("{a,b,c,d}{a,b,c,d}{a,b,c}"), null);
  assert.equal(expandBraces("{a,b,c,d}{a,b,c,d}{a,b}")?.length, 32);
});
