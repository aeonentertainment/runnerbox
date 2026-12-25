import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type } from "arktype";

// A tag as the image keeper makes it: the image's name, then 12 hex characters of its context hash.
const Tag = type(/^[a-z0-9][a-z0-9._\/-]*:[0-9a-f]{12}$/);

// The tag one kind's new containers last used, kept in a file so a restart can fall back to it when
// the context won't build or is gone. A file that's missing, unreadable or not one of `name`'s tags
// reads as none.
export function lastGoodTag(path: string, name: string) {
  return {
    read: async () => {
      const text = (await readFile(path, "utf8").catch(() => "")).trim();
      const tag = Tag(text);
      return tag instanceof type.errors || !tag.startsWith(`${name}:`) ? null : tag;
    },
    // Written beside it and renamed, so a crash never leaves half a tag.
    write: async (tag: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.new`, `${tag}\n`);
      await rename(`${path}.new`, path);
    },
  };
}

// Whether any of these kinds' files names `tag`, so it's still another kind's fallback and stays.
export async function recordedByAny(paths: ReadonlyArray<string>, tag: string) {
  const named = await Promise.all(paths.map(async (path) => (await readFile(path, "utf8").catch(() => "")).trim() === tag));
  return named.some(Boolean);
}
