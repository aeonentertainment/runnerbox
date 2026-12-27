import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { baseEnv, COMMIT_ID } from "../gitObjects.ts";
import type { PackageFile } from "./tarball.ts";

const IMPORT_TIMEOUT_MS = 60_000;
// Past this the store of packages is emptied and starts again, so it never grows without bound.
const MAX_STORE_KIB = 2 * 1024 * 1024;

type Ran = { readonly code: number | null; readonly stdout: string };
const run = (dir: string, args: ReadonlyArray<string>, input?: Buffer) =>
  new Promise<Ran>((resolve) => {
    const child = spawn("git", args, { cwd: dir, env: baseEnv(), stdio: ["pipe", "pipe", "ignore"], timeout: IMPORT_TIMEOUT_MS });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk.slice(0, 1_000_000)));
    child.on("error", () => resolve({ code: null, stdout }));
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? Buffer.alloc(0));
  });

// The store, a bare repository at `dir`, made once before anything is fetched into it.
export async function prepareStore(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return (await run(dir, ["init", "--quiet", "--bare", "."])).code === 0;
}

export type Stored = { readonly commit: string; readonly skipped: number };

// The package stored under `ref`, with how many of its files were left out, or null.
export async function storedPackage(dir: string, ref: string): Promise<Stored | null> {
  const found = await run(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const commit = found.stdout.trim();
  if (found.code !== 0 || !COMMIT_ID.test(commit)) return null;
  const message = await run(dir, ["log", "-1", "--format=%B", commit]);
  return { commit, skipped: Number(/^left out (\d+)$/m.exec(message.stdout)?.[1] ?? 0) };
}

// Whether `commit` is still in the store, which is emptied now and then.
export const stillStored = async (dir: string, commit: string) => COMMIT_ID.test(commit) && (await run(dir, ["cat-file", "-e", `${commit}^{commit}`])).code === 0;

// A package's files as one commit in the store, kept under `ref`, so the reviewer reads them as git
// objects the way it reads the pull request: never as files on disk, and with git's own limits on
// reading and searching. Every file is a plain, non-executable blob, and the commit has a fixed
// author and time, so the same files always make the same commit; its message says how many were
// left out. Past MAX_STORE_KIB of stored packages, every one is dropped first.
export async function storePackage(dir: string, ref: string, files: ReadonlyArray<PackageFile>, skipped: number): Promise<Stored | null> {
  const sizes = await run(dir, ["count-objects", "-v"]);
  const kib = [...sizes.stdout.matchAll(/^(?:size|size-pack): (\d+)$/gm)].reduce((total, match) => total + Number(match[1]), 0);
  if (kib > MAX_STORE_KIB) {
    const refs = await run(dir, ["for-each-ref", "--format=delete %(refname)", "refs/packages/"]);
    await run(dir, ["update-ref", "--stdin"], Buffer.from(refs.stdout));
    await run(dir, ["gc", "--prune=now", "--quiet"]);
  }
  // fast-import's own format: each file's path as is (unpacking left none needing quotes), then its
  // exact length in bytes, then its bytes.
  const message = `left out ${skipped}\n`;
  const parts: Buffer[] = [Buffer.from(`commit ${ref}\ncommitter runnerbox <runnerbox> 0 +0000\ndata ${Buffer.byteLength(message)}\n${message}`)];
  for (const file of files) parts.push(Buffer.from(`M 100644 inline ${file.path}\ndata ${file.bytes.length}\n`), file.bytes, Buffer.from("\n"));
  parts.push(Buffer.from("done\n"));
  const imported = await run(dir, ["fast-import", "--quiet", "--done", "--force"], Buffer.concat(parts));
  return imported.code === 0 ? storedPackage(dir, ref) : null;
}
