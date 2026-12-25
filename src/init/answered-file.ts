import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { InitContext, InitStep } from "./init-step.ts";
import { differences } from "./json-differences.ts";
import { madeFiles, readMade } from "./made.ts";

type AnsweredFile = {
  id: string;
  title: string;
  path: (context: InitContext) => string;
  // What the answers make of the file now.
  expected: (context: InitContext) => Promise<unknown>;
  mode: number;
  // Asked before the file is rewritten, once its differences are shown; false keeps it. Without
  // it, the default asks, yes by default for a file init wrote and no for one it didn't.
  beforeRewrite?: (context: InitContext) => Promise<boolean | null>;
};

const current = async (path: string): Promise<unknown> => {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return "a file that isn't JSON";
  }
};

// A JSON file made from the answers. It's done while it matches them. One that differs, from an
// edit or from answers given again, is shown line by line and rewritten only on a yes; one init
// didn't write is kept beside it as a .bak first.
export function answeredFile({ id, title, path, expected, mode, beforeRewrite }: AnsweredFile): InitStep {
  return {
    id,
    title,
    done: async (context) => differences(await current(path(context)), await expected(context)).length === 0,
    run: async (context) => {
      const { prompter, paths } = context;
      const file = path(context);
      const now = await expected(context);
      const was = await current(file);
      const ours = (await readMade(paths.made)).files.includes(file);
      if (was !== undefined) {
        prompter.say(`${file} differs from what the answers make of it:`);
        for (const line of differences(was, now)) prompter.say(`  ${line}`);
        const asked = (await beforeRewrite?.(context)) ?? null;
        const rewrite = asked ?? (await prompter.confirm(`Rewrite ${file} to match the answers?${ours ? "" : " Init didn't write it, so it's kept beside it as a .bak first."}`, ours));
        if (!rewrite) return prompter.say("  Kept as it is.");
        if (!ours) await copyFile(file, `${file}.${new Date().toISOString().replaceAll(":", "-")}.bak`);
      }
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, `${JSON.stringify(now, null, 2)}\n`, { mode });
      // Only a file init created is init's to remove; one a person made stays theirs.
      if (was === undefined) await madeFiles(paths.made, file);
    },
  };
}
