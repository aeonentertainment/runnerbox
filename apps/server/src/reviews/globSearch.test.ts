import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { listPaths, searchLines } from "./gitObjects.ts";

const root = await mkdtemp(join(tmpdir(), "runnerbox-glob-search-"));
after(() => rm(root, { recursive: true, force: true }));
const files = {
  "app/src/room.ts": "export const joinRoom = () => leave();\n",
  "app/src/RoomView.tsx": "joinRoom();\n",
  "app/README.md": "Rooms.\n",
  "app/lib/old.js": "joinRoom();\n",
  "pages/[id].ts": "export const page = 1;\n",
};
for (const [path, text] of Object.entries(files)) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
git("init", "--quiet");
git("add", ".");
git("-c", "user.email=x@example.com", "-c", "user.name=x", "commit", "--quiet", "-m", "files");
const head = git("rev-parse", "HEAD");
const listed = async (glob: string) => {
  const result = await listPaths(root, head, glob);
  return result.ok ? result.value : result.why;
};
const searched = async (pattern: string, glob?: string) => {
  const result = await searchLines(root, head, pattern, { glob });
  return result.ok ? result.value : result.why;
};

test("a glob with braces lists and searches every file its patterns match, so callers in .tsx aren't missed", async () => {
  assert.deepEqual(await listed("app/**/*.{ts,tsx}"), { paths: ["app/src/RoomView.tsx", "app/src/room.ts"], more: 0 });
  assert.deepEqual(await listed("app/{*,src/**}"), { paths: ["app/README.md", "app/src/RoomView.tsx", "app/src/room.ts"], more: 0 });
  const found = await searched("joinRoom\\(", "app/**/*.{ts,tsx}");
  assert.deepEqual(typeof found === "string" ? found : found.matches.map((match) => match.path), ["app/src/RoomView.tsx"]);
  // `[` and `]` are plain characters, as Next.js routes name files.
  assert.deepEqual(await listed("pages/[id].ts"), { paths: ["pages/[id].ts"], more: 0 });
  const page = await searched("page", "pages/[id].ts");
  assert.deepEqual(typeof page === "string" ? page : page.matches.map((match) => match.path), ["pages/[id].ts"]);
});

test("an empty answer says whether no file matched the glob or no line matched in the files searched", async () => {
  assert.deepEqual(await listed("nowhere/**"), { paths: [], more: 0, note: "No file matches that glob." });
  assert.deepEqual(await searched("joinRoom", "nowhere/**/*.{ts,tsx}"), { matches: [], more: false, note: "No file matches that glob, so nothing was searched." });
  assert.deepEqual(await searched("neverWritten", "app/**/*.{ts,tsx}"), { matches: [], more: false, note: "No line matches in the 2 files searched." });
  assert.deepEqual(await searched("neverWritten"), { matches: [], more: false, note: "No line matches in the 5 files searched." });
});

test("a glob whose braces stand for too many patterns is refused, saying so", async () => {
  assert.match(String(await listed("{a,b,c,d}{a,b,c,d}{a,b,c}")), /more than 32 patterns/);
  assert.match(String(await searched("x", "{a,b,c,d}{a,b,c,d}{a,b,c}")), /more than 32 patterns/);
});
