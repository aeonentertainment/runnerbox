import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { InitContext, InitStep } from "./init-step.ts";
import { differences } from "./json-differences.ts";
import { madeFiles } from "./made.ts";

type AnsweredFile = {
  id: string;
  title: string;
  path: (context: InitContext) => string;
  // What the answers make of the file now.
  expected: (context: InitContext) => Promise<unknown>;
  mode: number;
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

// A JSON file made from the answers. It's done while it matches them; one that differs, from an
// edit or from answers given again, is shown line by line and rewritten only on a yes.
export function answeredFile({ id, title, path, expected, mode }: AnsweredFile): InitStep {
  return {
    id,
    title,
    done: async (context) => differences(await current(path(context)), await expected(context)).length === 0,
    run: async (context) => {
      const file = path(context);
      const now = await expected(context);
      const was = await current(file);
      if (was !== undefined) {
        context.prompter.say(`${file} differs from what the answers make of it:`);
        for (const line of differences(was, now)) context.prompter.say(`  ${line}`);
        if (!(await context.prompter.confirm(`Rewrite ${file} to match the answers?`, true))) return context.prompter.say(`  Kept as it is.`);
      }
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, `${JSON.stringify(now, null, 2)}\n`, { mode });
      // Only a file init created is init's to remove; one a person made stays theirs.
      if (was === undefined) await madeFiles(context.paths.made, file);
    },
  };
}
